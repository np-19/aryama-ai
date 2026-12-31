"""Preflight untrusted output metadata, then enforce the same limits during reads."""
from functools import partial
from itertools import chain
import json
import os
from pathlib import Path
import re
import stat

EXPORT_NAME = re.compile(r"[\w -][\w .-]{0,119}")
EXPORT_LIMIT = 8
EXPORT_BYTES = 25 * 1024 * 1024
IMAGE_LIMIT = 20
IMAGE_BYTES = 50 * 1024 * 1024
MAX_ENTRIES = 2048
MAX_SCRATCH = 128 * 1024 * 1024
COLLECT_MAGIC = b"ARYAMA_COLLECT_V1\n"
_MAX_MANIFEST_BYTES = 65536

_REMOTE_COLLECT_SCRIPT = """exec python3 -I - "$@" <<'ARYAMA_EOF'
import json, os, re, stat, sys
out_dir, work_dir, want_exp, want_img, ext_csv = sys.argv[1:6]
exts = frozenset(e for e in ext_csv.split(",") if e)
exp_re = re.compile(r"[\\w -][\\w .-]{0,119}")
magic = b"ARYAMA_COLLECT_V1\\n"

def fail(msg):
    sys.stdout.buffer.write(magic + json.dumps({"error": msg}).encode("utf-8") + b"\\n")
    sys.exit(0)

exports, images = [], []
if want_exp == "1" and os.path.isdir(out_dir):
    seen, total = set(), 0
    with os.scandir(out_dir) as it:
        for entry in it:
            st = entry.stat(follow_symlinks=False)
            if not stat.S_ISREG(st.st_mode):
                fail("Invalid output file")
            name = entry.name
            if not exp_re.fullmatch(name) or name in seen:
                fail("Invalid output file")
            seen.add(name)
            total += st.st_size
            if len(exports) + 1 > 8 or total > 25 * 1024 * 1024:
                fail("Output limit exceeded (8 files, 25 MiB)")
            exports.append((name, entry.path, st.st_size))
    exports.sort(key=lambda item: item[0])

if want_img == "1":
    seen, total = set(), 0
    for d in (work_dir, os.path.join(work_dir, "_auto_plots")):
        if not os.path.isdir(d):
            continue
        with os.scandir(d) as it:
            for entry in it:
                name = entry.name
                if name.startswith("."):
                    continue
                _, ext = os.path.splitext(name)
                if ext.lower() not in exts:
                    continue
                st = entry.stat(follow_symlinks=False)
                if not stat.S_ISREG(st.st_mode):
                    continue
                if name in seen:
                    continue
                seen.add(name)
                total += st.st_size
                if len(images) + 1 > 20 or total > 50 * 1024 * 1024:
                    fail("Image limit exceeded")
                images.append((name, entry.path, st.st_size))
    images.sort(key=lambda item: (item[0], item[1]))

chunks = []
for _, path, size in (*exports, *images):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    try:
        buf = bytearray()
        while True:
            part = os.read(fd, 65536)
            if not part:
                break
            buf.extend(part)
    finally:
        os.close(fd)
    if len(buf) != size:
        fail("Output size changed")
    chunks.append(bytes(buf))

manifest = {
    "exports": [{"name": n, "size": s} for n, _, s in exports],
    "images": [{"name": n, "size": s} for n, _, s in images],
}
sys.stdout.buffer.write(magic + json.dumps(manifest, separators=(",", ":")).encode("utf-8") + b"\\n")
for chunk in chunks:
    sys.stdout.buffer.write(chunk)
ARYAMA_EOF"""


def check_budget(count, size, images=False):
    if images:
        if count > IMAGE_LIMIT or size > IMAGE_BYTES:
            raise ValueError("Image limit exceeded")
    elif count > EXPORT_LIMIT or size > EXPORT_BYTES:
        raise ValueError("Output limit exceeded (8 files, 25 MiB)")


def collect(entries, read, *, images=False):
    plan = []
    total = 0
    seen = set()
    for name, path, size in entries:
        if not isinstance(size, int) or size < 0 or Path(name).name != name:
            raise ValueError("Invalid output file")
        if not images and (not EXPORT_NAME.fullmatch(name) or name in seen):
            raise ValueError("Invalid output file")
        seen.add(name)
        total += size
        check_budget(len(plan) + 1, total, images)
        plan.append((name, path, size))
    result = []
    for name, path, size in sorted(plan):
        data = read(path, size)
        if len(data) != size:
            raise ValueError("Output size changed")
        result.append((name, data))
    return result


def local_files(root):
    """Walk by directory descriptor so a live rename cannot redirect the scan."""
    count = total = 0

    def walk(directory, fd, depth):
        nonlocal count, total
        if depth > 32:
            raise ValueError("Workspace limit exceeded")
        with os.scandir(fd) as entries:
            for entry in entries:
                try:
                    info = entry.stat(follow_symlinks=False)
                    count += 1
                    total += info.st_size
                    if count > MAX_ENTRIES or total > MAX_SCRATCH:
                        raise ValueError("Workspace limit exceeded")
                    path = directory / entry.name
                    if stat.S_ISREG(info.st_mode):
                        yield entry.name, path, info.st_size
                    elif directory == root / "output":
                        raise ValueError("Invalid output file")
                    elif stat.S_ISDIR(info.st_mode):
                        child = os.open(entry.name, os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=fd)
                        try:
                            yield from walk(path, child, depth + 1)
                        finally:
                            os.close(child)
                except FileNotFoundError:
                    continue  # scratch files can disappear during monitoring

    for directory in (root / "work", root / "output"):
        fd = os.open(directory, os.O_DIRECTORY | os.O_NOFOLLOW)
        try:
            yield from walk(directory, fd, 0)
        finally:
            os.close(fd)


def local_read(path, size):
    with path.open("rb") as stream:
        return stream.read(size + 1)


def remote_files(fs, directory, extensions=None, *, cache=None):
    base = directory.rstrip("/")
    for entry in fs.listdir(directory):
        path = entry.path if entry.path.startswith("/") else f"{base}/{entry.path}"
        name = Path(path).name
        kind = entry.kind
        if extensions:
            if kind != "file" or name.startswith(".") or Path(name).suffix.lower() not in extensions:
                continue
        elif kind != "file" or path != f"{base}/{name}":
            raise ValueError("Invalid output file")
        size = getattr(entry, "size", None)
        if size is None:
            data = bytes(fs.read_bytes(path))
            size = len(data)
            if cache is not None:
                cache[path] = data
        yield name, path, size


def remote_read(fs, path, size, *, cache=None):
    if cache is not None and path in cache:
        data = cache.pop(path)
    else:
        data = bytes(fs.read_bytes(path))
    if len(data) != size:
        raise ValueError("Output size changed")
    return data


def _parse_bundle_section(items, payload: bytes, offset: int, allowed: bool) -> tuple[list[tuple[str, tuple[int, int], int]], int]:
    if not isinstance(items, list):
        raise ValueError("Invalid output file")
    if not allowed and items:
        raise ValueError("Invalid output file")
    entries: list[tuple[str, tuple[int, int], int]] = []
    for item in items:
        if not isinstance(item, dict):
            raise ValueError("Invalid output file")
        name = item.get("name")
        size = item.get("size")
        if not isinstance(name, str) or isinstance(size, bool) or not isinstance(size, int) or size < 0:
            raise ValueError("Invalid output file")
        if offset + size > len(payload):
            raise ValueError("Output size changed")
        entries.append((name, (offset, size), size))
        offset += size
    return entries, offset


def parse_remote_bundle(
    raw: bytes,
    *,
    collect_exports: bool,
    collect_images: bool,
) -> tuple[list[tuple[str, bytes]], list[tuple[str, bytes]]] | None:
    """Decode and validate a single-round-trip remote output bundle."""
    if not raw.startswith(COLLECT_MAGIC):
        return None
    rest = raw[len(COLLECT_MAGIC):]
    header_line, sep, payload = rest.partition(b"\n")
    if not sep or len(header_line) > _MAX_MANIFEST_BYTES:
        raise ValueError("Invalid output file")
    try:
        header = json.loads(header_line.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise ValueError("Invalid output file") from exc
    if not isinstance(header, dict):
        raise ValueError("Invalid output file")
    if "error" in header:
        raise ValueError(str(header["error"]))

    offset = 0
    export_entries, offset = _parse_bundle_section(header.get("exports", []), payload, offset, collect_exports)
    image_entries, offset = _parse_bundle_section(header.get("images", []), payload, offset, collect_images)
    if offset != len(payload):
        raise ValueError("Output size changed")

    def _slice_read(span: tuple[int, int], size: int) -> bytes:
        start, length = span
        return payload[start:start + length]

    raw_exports = collect(export_entries, _slice_read) if collect_exports else []
    raw_images = collect(image_entries, _slice_read, images=True) if collect_images else []
    return raw_exports, raw_images


def collect_remote(
    sandbox,
    *,
    output_dir: str,
    work_dir: str,
    collect_exports: bool,
    collect_images: bool,
    image_extensions: frozenset[str],
) -> tuple[list[tuple[str, bytes]], list[tuple[str, bytes]]]:
    """Collect remote exports and images in a single command round trip, with SDK fallback."""
    if not collect_exports and not collect_images:
        return [], []
    res = sandbox.run_command(
        "sh",
        [
            "-c",
            _REMOTE_COLLECT_SCRIPT,
            "aryama-collect",
            output_dir,
            work_dir,
            "1" if collect_exports else "0",
            "1" if collect_images else "0",
            ",".join(sorted(image_extensions)),
        ],
        cwd="/",
        env={},
        kill_after=15,
        capture_output=True,
    )
    stdout = getattr(res, "stdout", b"")
    if isinstance(stdout, str):
        stdout = stdout.encode("utf-8", errors="surrogateescape")
    parsed = parse_remote_bundle(
        stdout,
        collect_exports=collect_exports,
        collect_images=collect_images,
    )
    if parsed is not None:
        return parsed
    code = getattr(res, "returncode", getattr(res, "exit_code", 0))
    if code not in (0, None):
        raise RuntimeError(f"Remote output collection failed with exit code {code}")

    cache: dict[str, bytes] = {}
    read = partial(remote_read, sandbox.fs, cache=cache)
    raw_exports = collect(remote_files(sandbox.fs, output_dir, cache=cache), read) if collect_exports else []
    raw_images = []
    if collect_images:
        images = chain.from_iterable(
            remote_files(sandbox.fs, d, image_extensions, cache=cache)
            for d in (work_dir, f"{work_dir}/_auto_plots")
        )
        raw_images = collect(images, read, images=True)
    return raw_exports, raw_images
