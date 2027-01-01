"""Ephemeral /tmp LRU tarball snapshot cache for fast, rate-limit-free repo inspection."""
import asyncio
from dataclasses import dataclass
import hashlib
import io
import json
import os
from pathlib import Path
import shutil
import tarfile
import tempfile
import time
from typing import Literal, Optional
import uuid

from app.services.github_client import GitHubApiError, GitHubClient
from app.services.source_sync import MAX_REPO_FILE_BYTES, should_index_repo_path

SNAPSHOT_CACHE_DIR = Path(tempfile.gettempdir()) / "aryama-repo-cache"
MAX_TARBALL_BYTES, MAX_EXTRACTED_BYTES, MAX_EXTRACTED_FILES, MAX_CACHE_BYTES = (
    50 * 1024 * 1024, 100 * 1024 * 1024, 10_000, 250 * 1024 * 1024,
)
_snapshot_locks: dict[tuple[int, str], asyncio.Lock] = {}


class _SnapshotTooLargeError(Exception):
    pass


@dataclass(frozen=True)
class RepoSnapshot:
    mode: Literal["local", "api_only"]
    root: Optional[Path]
    commit_sha: str
    file_count: int = 0
    reason: Optional[str] = None


def _get_lock(key: str) -> asyncio.Lock:
    lock_key = (id(asyncio.get_running_loop()), key)
    if lock_key not in _snapshot_locks:
        if len(_snapshot_locks) > 512:
            _snapshot_locks.clear()
        _snapshot_locks[lock_key] = asyncio.Lock()
    return _snapshot_locks[lock_key]


def _extract_tarball_safe(
    tar_bytes: bytes, staging_dir: Path, path_prefix: str, *, max_files: int, max_extracted_bytes: int,
) -> int:
    files_root = staging_dir / "files"
    files_root.mkdir(parents=True, exist_ok=True)
    resolved_root, clean_prefix = files_root.resolve(), path_prefix.strip("/")
    files_written = total_bytes = 0

    with tarfile.open(fileobj=io.BytesIO(tar_bytes), mode="r:*") as tf:
        for member in tf:
            if not member.isfile():
                continue
            parts = [p for p in member.name.split("/") if p]
            if len(parts) < 2 or any(p in ("", ".", "..") for p in parts[1:]):
                continue
            rel_path = "/".join(parts[1:])
            if not should_index_repo_path(rel_path, member.size, clean_prefix):
                continue
            if files_written >= max_files:
                raise _SnapshotTooLargeError()
            src = tf.extractfile(member)
            if src is None:
                continue
            with src:
                buf = bytearray()
                while chunk := src.read(65536):
                    if b"\x00" in chunk or len(buf) + len(chunk) > MAX_REPO_FILE_BYTES:
                        buf = bytearray()
                        break
                    buf.extend(chunk)
                if not buf and member.size > 0:
                    continue
                if total_bytes + len(buf) > max_extracted_bytes:
                    raise _SnapshotTooLargeError()
                dest = (files_root / rel_path).resolve()
                if not dest.is_relative_to(resolved_root):
                    continue
                dest.parent.mkdir(parents=True, exist_ok=True)
                dest.write_bytes(buf)
                files_written += 1
                total_bytes += len(buf)

    (staging_dir / "meta.json").write_text(json.dumps({"file_count": files_written, "total_bytes": total_bytes}), encoding="utf-8")
    (staging_dir / ".ready").write_text(str(time.time()), encoding="utf-8")
    return files_written


def _evict_lru(base_dir: Path, max_cache_bytes: int, *, keep_key: str) -> None:
    if not base_dir.exists():
        return
    entries, total = [], 0
    for child in base_dir.iterdir():
        if not child.is_dir() or child.name.startswith("tmp_"):
            continue
        ready = child / ".ready"
        mtime = (ready if ready.exists() else child).stat().st_mtime
        size = sum((Path(dp) / f).stat().st_size for dp, _, fns in os.walk(child, followlinks=False) for f in fns)
        total += size
        if child.name != keep_key:
            entries.append((mtime, size, child))
    for _mtime, size, child in sorted(entries, key=lambda item: item[0]):
        if total <= max_cache_bytes:
            break
        shutil.rmtree(child, ignore_errors=True)
        total -= size


def _touch_ready(ready_file: Path) -> int:
    try:
        os.utime(ready_file, None)
        return int(json.loads((ready_file.parent / "meta.json").read_text(encoding="utf-8")).get("file_count", 0))
    except Exception:
        return 0


async def ensure_repo_snapshot(
    client: GitHubClient, owner: str, repo: str, commit_sha: str,
    *, path_prefix: str = "", token: Optional[str] = None, cache_dir: Optional[Path] = None,
) -> RepoSnapshot:
    """Return a cached local snapshot for (owner, repo, commit_sha) or fall back to api_only."""
    base_dir = cache_dir or SNAPSHOT_CACHE_DIR
    key = hashlib.sha256(f"{owner.lower()}/{repo.lower()}@{commit_sha}:{path_prefix.strip('/')}".encode()).hexdigest()[:24]
    target_dir = base_dir / key
    ready_file = target_dir / ".ready"

    if ready_file.exists():
        return RepoSnapshot(mode="local", root=target_dir / "files", commit_sha=commit_sha,
                            file_count=await asyncio.to_thread(_touch_ready, ready_file))

    async with _get_lock(key):
        if ready_file.exists():
            return RepoSnapshot(mode="local", root=target_dir / "files", commit_sha=commit_sha,
                                file_count=await asyncio.to_thread(_touch_ready, ready_file))
        try:
            tar_bytes = await client.download_tarball(owner, repo, commit_sha, token=token, max_bytes=MAX_TARBALL_BYTES)
        except GitHubApiError as exc:
            if exc.status == 413:
                return RepoSnapshot(mode="api_only", root=None, commit_sha=commit_sha,
                                    reason="Repository archive exceeds 50 MB snapshot cap. Using GitHub API fallback — set a Subfolder for fast local search.")
            raise

        base_dir.mkdir(parents=True, exist_ok=True)
        staging_dir = base_dir / f"tmp_{key}_{uuid.uuid4().hex[:8]}"
        try:
            file_count = await asyncio.to_thread(
                _extract_tarball_safe, tar_bytes, staging_dir, path_prefix,
                max_files=MAX_EXTRACTED_FILES, max_extracted_bytes=MAX_EXTRACTED_BYTES,
            )
            try:
                os.replace(staging_dir, target_dir)
            except OSError:
                shutil.rmtree(staging_dir, ignore_errors=True) if ready_file.exists() else (
                    shutil.rmtree(target_dir, ignore_errors=True), os.replace(staging_dir, target_dir)
                )
        except _SnapshotTooLargeError:
            shutil.rmtree(staging_dir, ignore_errors=True)
            return RepoSnapshot(mode="api_only", root=None, commit_sha=commit_sha,
                                reason="Repository exceeds 100 MB / 10,000-file snapshot cap. Using GitHub API fallback — set a Subfolder for fast local search.")
        except Exception:
            shutil.rmtree(staging_dir, ignore_errors=True)
            raise

        await asyncio.to_thread(_evict_lru, base_dir, MAX_CACHE_BYTES, keep_key=key)
        return RepoSnapshot(mode="local", root=target_dir / "files", commit_sha=commit_sha, file_count=file_count)
