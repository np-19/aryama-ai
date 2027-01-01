"""Ephemeral /tmp LRU tarball snapshot cache for fast, rate-limit-free repo inspection."""
import asyncio
from dataclasses import dataclass
import hashlib
import inspect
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

from app.core.config import settings
from app.services.github_client import GitHubApiError, GitHubClient
from app.services.source_sync import MAX_REPO_FILE_BYTES, should_index_repo_path

SNAPSHOT_CACHE_DIR = Path(tempfile.gettempdir()) / "aryama-repo-cache"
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
    tar_source: Path | bytes, staging_dir: Path, path_prefix: str, *, max_files: int, max_extracted_bytes: int, repo_scope: str = "",
) -> int:
    files_root = staging_dir / "files"
    files_root.mkdir(parents=True, exist_ok=True)
    resolved_root, clean_prefix = files_root.resolve(), path_prefix.strip("/")
    files_written = total_bytes = 0

    open_kwargs = {"name": tar_source, "mode": "r:*"} if isinstance(tar_source, Path) else {"fileobj": io.BytesIO(tar_source), "mode": "r:*"}
    with tarfile.open(**open_kwargs) as tf:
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

    (staging_dir / "meta.json").write_text(
        json.dumps({"file_count": files_written, "total_bytes": total_bytes, "repo_scope": repo_scope}), encoding="utf-8",
    )
    (staging_dir / ".ready").write_text(str(time.time()), encoding="utf-8")
    return files_written


def _read_repo_scope(child: Path) -> str:
    try:
        return str(json.loads((child / "meta.json").read_text(encoding="utf-8")).get("repo_scope") or "")
    except Exception:
        return ""


def _evict_lru(
    base_dir: Path,
    max_cache_bytes: int,
    *,
    keep_key: str,
    ttl_seconds: Optional[int] = None,
    repo_scope: Optional[str] = None,
) -> None:
    if not base_dir.exists():
        return
    now = time.time()
    entries, total = [], 0
    for child in base_dir.iterdir():
        if not child.is_dir() or child.name.startswith("tmp_"):
            continue
        if child.name != keep_key and repo_scope and _read_repo_scope(child) == repo_scope:
            shutil.rmtree(child, ignore_errors=True)
            continue
        ready = child / ".ready"
        mtime = (ready if ready.exists() else child).stat().st_mtime
        if ttl_seconds is not None and child.name != keep_key and (now - mtime) > ttl_seconds:
            shutil.rmtree(child, ignore_errors=True)
            continue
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


def _is_fresh(ready_file: Path, ttl_seconds: int) -> bool:
    try:
        return ready_file.exists() and (time.time() - ready_file.stat().st_mtime) <= ttl_seconds
    except OSError:
        return False


async def ensure_repo_snapshot(
    client: GitHubClient, owner: str, repo: str, commit_sha: str,
    *, path_prefix: str = "", token: Optional[str] = None, cache_dir: Optional[Path] = None,
) -> RepoSnapshot:
    """Return a cached local snapshot for (owner, repo, commit_sha) or fall back to api_only."""
    base_dir = cache_dir or SNAPSHOT_CACHE_DIR
    repo_scope = f"{owner.lower()}/{repo.lower()}:{path_prefix.strip('/')}"
    key = hashlib.sha256(f"{owner.lower()}/{repo.lower()}@{commit_sha}:{path_prefix.strip('/')}".encode()).hexdigest()[:24]
    target_dir = base_dir / key
    ready_file = target_dir / ".ready"
    max_tarball_mb = settings.GITHUB_SNAPSHOT_MAX_TARBALL_MB
    max_extracted_mb = settings.GITHUB_SNAPSHOT_MAX_EXTRACTED_MB
    max_files = settings.GITHUB_SNAPSHOT_MAX_FILES
    max_cache_bytes = settings.GITHUB_SNAPSHOT_MAX_CACHE_MB * 1024 * 1024
    ttl_seconds = settings.GITHUB_SNAPSHOT_TTL_SECONDS

    if _is_fresh(ready_file, ttl_seconds):
        return RepoSnapshot(mode="local", root=target_dir / "files", commit_sha=commit_sha,
                            file_count=await asyncio.to_thread(_touch_ready, ready_file))

    async with _get_lock(key):
        if _is_fresh(ready_file, ttl_seconds):
            return RepoSnapshot(mode="local", root=target_dir / "files", commit_sha=commit_sha,
                                file_count=await asyncio.to_thread(_touch_ready, ready_file))
        if target_dir.exists():
            await asyncio.to_thread(shutil.rmtree, target_dir, ignore_errors=True)
        base_dir.mkdir(parents=True, exist_ok=True)
        tar_tmp = base_dir / f"dl_{key}_{uuid.uuid4().hex[:8]}.tar.gz"
        staging_dir = base_dir / f"tmp_{key}_{uuid.uuid4().hex[:8]}"
        supports_dest = "dest_path" in inspect.signature(client.download_tarball).parameters
        try:
            dl_kwargs: dict = {"token": token, "max_bytes": max_tarball_mb * 1024 * 1024}
            if supports_dest:
                dl_kwargs["dest_path"] = tar_tmp
            tar_bytes = await client.download_tarball(owner, repo, commit_sha, **dl_kwargs)
        except GitHubApiError as exc:
            tar_tmp.unlink(missing_ok=True)
            if exc.status == 413:
                return RepoSnapshot(mode="api_only", root=None, commit_sha=commit_sha,
                                    reason=f"Repository archive exceeds {max_tarball_mb} MB snapshot cap. Using GitHub API fallback — set a Subfolder for fast local search.")
            raise
        except Exception:
            tar_tmp.unlink(missing_ok=True)
            raise

        tar_source: Path | bytes = tar_tmp if (supports_dest and tar_tmp.exists() and tar_tmp.stat().st_size > 0) else tar_bytes
        try:
            file_count = await asyncio.to_thread(
                _extract_tarball_safe, tar_source, staging_dir, path_prefix,
                max_files=max_files, max_extracted_bytes=max_extracted_mb * 1024 * 1024, repo_scope=repo_scope,
            )
            try:
                os.replace(staging_dir, target_dir)
            except OSError:
                shutil.rmtree(staging_dir, ignore_errors=True) if _is_fresh(ready_file, ttl_seconds) else (
                    shutil.rmtree(target_dir, ignore_errors=True), os.replace(staging_dir, target_dir)
                )
        except _SnapshotTooLargeError:
            shutil.rmtree(staging_dir, ignore_errors=True)
            return RepoSnapshot(mode="api_only", root=None, commit_sha=commit_sha,
                                reason=f"Repository exceeds {max_extracted_mb} MB / {max_files:,}-file snapshot cap. Using GitHub API fallback — set a Subfolder for fast local search.")
        except Exception:
            shutil.rmtree(staging_dir, ignore_errors=True)
            raise
        finally:
            tar_tmp.unlink(missing_ok=True)

        await asyncio.to_thread(
            _evict_lru, base_dir, max_cache_bytes, keep_key=key, ttl_seconds=ttl_seconds, repo_scope=repo_scope,
        )
        return RepoSnapshot(mode="local", root=target_dir / "files", commit_sha=commit_sha, file_count=file_count)
