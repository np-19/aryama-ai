"""Short-lived, in-memory code snapshots. No archive paths are written to disk."""
import asyncio
from bisect import bisect_right
from collections import OrderedDict
from dataclasses import dataclass
import weakref
import shutil
import subprocess
from urllib.parse import quote

from app.services.source_sync import extract_tar_gz_entries, should_index_repo_path

MAX_CACHE_BYTES = 96 * 1024 * 1024
MAX_ENTRIES = 8
CACHE_SECONDS = 300


@dataclass
class Snapshot:
    files: dict[str, bytes]
    size: int


def _snapshot(archive: bytes, prefix: str) -> Snapshot:
    files = extract_tar_gz_entries(
        archive, lambda path, size: should_index_repo_path(path, size, prefix)
    )
    text = {}
    for path, raw in files.items():
        if not raw or b"\x00" in raw:
            continue
        data = raw.replace(b"\r\n", b"\n").replace(b"\r", b"\n")
        text[path] = data if data.endswith(b"\n") else data + b"\n"
    return Snapshot(text, sum(map(len, text.values())))


class SnapshotCache:
    def __init__(self):
        self.items = OrderedDict()
        self.locks = [asyncio.Lock() for _ in range(16)]
        # Bound transient archive and decompression buffers per worker.
        self.download_slots = asyncio.Semaphore(2)

    def _expire(self, key, snapshot):
        if snapshot is not None and self.items.get(key) is snapshot:
            self.items.pop(key)

    async def get(self, data, sha):
        # Authorization and branch resolution run before every cache lookup.
        key = (data["scope"], data["owner"], data["repo"], data["path_prefix"], sha)
        async with self.locks[hash(key) % len(self.locks)]:
            if key in self.items:
                self.items.move_to_end(key)
                return self.items[key]
            async with self.download_slots:
                archive = await data["client"].download_tarball(
                    data["owner"], data["repo"], sha, token=data["token"]
                )
                snapshot = await asyncio.to_thread(_snapshot, archive, data["path_prefix"])
            self.items[key] = snapshot
            while len(self.items) > MAX_ENTRIES or sum(s.size for s in self.items.values()) > MAX_CACHE_BYTES:
                self.items.popitem(last=False)
            # Do not keep evicted snapshots alive through timer callbacks.
            ref = weakref.ref(snapshot)
            asyncio.get_running_loop().call_later(CACHE_SECONDS, lambda: self._expire(key, ref()))
            return snapshot


snapshots = SnapshotCache()


def in_scope(path: str, prefix: str) -> bool:
    return (all(part not in {"", ".", ".."} for part in path.split("/"))
            and (not prefix or path == prefix or path.startswith(prefix + "/")))


def _matches(content: bytes, query: str, limit: int):
    rg = shutil.which("rg")
    if rg:
        # Literal search over stdin only. No shell, file paths or regex from the model.
        result = subprocess.run(
            [rg, "--no-config", "--color=never", "-n", "-i", "-F", "-m", str(limit),
             "--", query, "-"], input=content, capture_output=True, timeout=8,
        )
        if result.returncode not in (0, 1):
            raise ValueError("Repository search failed.")
        for row in result.stdout.split(b"\n"):
            if row:
                number, _, line = row.partition(b":")
                yield int(number), line
    else:
        from io import BytesIO
        needle = query.casefold()
        for number, line in enumerate(BytesIO(content), 1):
            if needle in line.decode("utf-8", "replace").casefold():
                yield number, line.rstrip(b"\n")
                limit -= 1
                if not limit:
                    break


def search(snapshot: Snapshot, repo: str, sha: str, path: str, query: str, limit: int):
    # One rg invocation. Map its line numbers back to the original files.
    paths, starts, parts = [], [], []
    start = 1
    for name, data in snapshot.files.items():
        if path and not in_scope(name, path):
            continue
        paths.append(name)
        starts.append(start)
        parts.append(data)
        start += data.count(b"\n")
    hits = []
    for number, raw in _matches(b"".join(parts), query, limit + 1):
        index = bisect_right(starts, number) - 1
        name = paths[index]
        line = number - starts[index] + 1
        text = raw.decode("utf-8", "replace")
        offset = max(0, text.casefold().find(query.casefold()) - 100)
        hits.append({
            "path": name, "line": line, "text": text[offset:offset + 400],
            "url": f"https://github.com/{repo}/blob/{sha}/{quote(name)}#L{line}",
        })
    return {"repo": repo, "commit": sha, "files_searched": len(paths),
            "matches": hits[:limit], "truncated": len(hits) > limit}
