"""Space source synchronization (notes, web URLs, and GitHub repositories)."""
import asyncio
from datetime import datetime, timezone
import hashlib
import io
import logging
import tarfile
from typing import Any, Callable, Dict, List, Optional
import uuid
from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.jobs import enqueue_source_sync_task
from app.db.database import AsyncSessionLocal
from app.db.models import Document, DocumentChunk, SpaceSource
from app.services.document_ingest import (
    _embed_chunks_concurrently,
    chunk_code_or_markdown,
    ingest_source_document,
)
from app.services.github_client import GitHubApiError, GitHubClient
from app.services.github_config import GitHubConfig, read_github_config
from app.services.github_connections import resolve_github_access_token
from app.services.url_fetch import crawl_url_source

logger = logging.getLogger(__name__)

MAX_REPO_FILES = 300
MAX_REPO_FILE_BYTES = 256 * 1024
MAX_REPO_TOTAL_BYTES = 12 * 1024 * 1024

IGNORED_DIRS = frozenset({
    "node_modules", ".git", "dist", "build", ".next", ".nuxt", "vendor",
    "__pycache__", ".venv", "venv", "coverage", ".turbo", ".cache", "target",
})

IGNORED_FILENAMES = frozenset({
    "package-lock.json", "yarn.lock", "pnpm-lock.yaml", "bun.lockb",
    "cargo.lock", "poetry.lock", "go.sum", "composer.lock", "gemfile.lock",
})

BINARY_EXTS = frozenset({
    "png", "jpg", "jpeg", "gif", "webp", "ico", "bmp", "tiff", "svg",
    "pdf", "zip", "tar", "gz", "bz2", "xz", "7z", "rar",
    "woff", "woff2", "ttf", "otf", "eot",
    "mp3", "mp4", "wav", "ogg", "webm", "mov", "avi",
    "exe", "dll", "so", "dylib", "bin", "wasm", "pyc", "class", "o", "a",
    "sqlite", "db", "DS_Store",
})


def should_index_repo_path(file_path: str, size: int = 0, path_prefix: str = "") -> bool:
    if not file_path or size > MAX_REPO_FILE_BYTES:
        return False
    clean_prefix = path_prefix.strip("/")
    if clean_prefix and file_path != clean_prefix and not file_path.startswith(f"{clean_prefix}/"):
        return False
    parts = file_path.split("/")
    for part in parts[:-1]:
        if part in IGNORED_DIRS:
            return False
    filename = parts[-1]
    if filename.lower() in IGNORED_FILENAMES:
        return False
    ext = filename.rsplit(".", 1)[-1].lower() if "." in filename else ""
    if ext and ext in BINARY_EXTS:
        return False
    return True


def _sha256(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def _looks_binary(buf: bytes) -> bool:
    return b"\x00" in buf[:4096]


def extract_tar_gz_entries(
    tar_gz_bytes: bytes,
    predicate: Callable[[str, int], bool],
) -> Dict[str, bytes]:
    extracted: Dict[str, bytes] = {}
    with tarfile.open(fileobj=io.BytesIO(tar_gz_bytes), mode="r:gz") as tf:
        for member in tf.getmembers():
            if not member.isfile():
                continue
            raw_name = member.name.lstrip("./")
            rel_path = raw_name.split("/", 1)[1] if "/" in raw_name else raw_name
            if not rel_path or not predicate(rel_path, member.size):
                continue
            f = tf.extractfile(member)
            if f is None:
                continue
            extracted[rel_path] = f.read()
    return extracted


async def _sync_note_source(db: AsyncSession, source: SpaceSource) -> None:
    content = str((source.config or {}).get("content") or "")
    if not content.strip():
        raise ValueError("Note content cannot be empty.")
    content_hash = _sha256(content)
    raw_chunks = chunk_code_or_markdown(content, path=source.title)
    chunks = [
        {
            "page_number": 1,
            "chunk_text": c["chunk_text"],
            "metadata": {
                "path": source.title,
                "start_line": c["start_line"],
                "end_line": c["end_line"],
                "source_kind": "note",
            },
        }
        for c in raw_chunks
    ]

    await db.execute(delete(Document).where(Document.source_id == source.id, Document.user_id == source.user_id))
    await ingest_source_document(
        db,
        source.user_id,
        space_id=source.space_id,
        source_id=source.id,
        source_kind="note",
        filename=source.title,
        file_type="md",
        external_path=source.title,
        content_hash=content_hash,
        chunks=chunks,
    )
    source.status = "ready"
    source.sync_cursor = content_hash
    source.item_count = 1
    source.error_message = None
    source.last_synced_at = datetime.now(timezone.utc)


async def _sync_url_source(
    db: AsyncSession,
    source: SpaceSource,
    *,
    crawl_fn=crawl_url_source,
) -> None:
    cfg = source.config or {}
    raw_url = str(cfg.get("url") or "")
    if not raw_url:
        raise ValueError("URL source is missing url.")
    crawl_mode = "docs_prefix" if cfg.get("crawl_mode") == "docs_prefix" else "page"
    max_pages = int(cfg.get("max_pages") or 15)

    pages = await crawl_fn(raw_url, mode=crawl_mode, max_pages=max_pages)
    if not pages:
        raise ValueError("Could not extract readable text from the URL.")

    existing_rows = (await db.execute(
        select(Document.id, Document.external_path, Document.content_hash).where(
            Document.source_id == source.id,
            Document.user_id == source.user_id,
        )
    )).fetchall()
    existing_by_url = {row.external_path or "": row for row in existing_rows}
    fetched_urls = {p["url"] for p in pages}

    for row in existing_rows:
        if (row.external_path or "") not in fetched_urls:
            await db.execute(delete(Document).where(Document.id == row.id))

    pending_chunks: List[DocumentChunk] = []
    for page in pages:
        prev = existing_by_url.get(page["url"])
        if prev and prev.content_hash == page["content_hash"]:
            continue
        raw_chunks = chunk_code_or_markdown(page["text"], path=page["title"] or page["url"])
        chunks = [
            {
                "page_number": 1,
                "chunk_text": c["chunk_text"],
                "metadata": {
                    "url": page["url"],
                    "title": page["title"],
                    "start_line": c["start_line"],
                    "end_line": c["end_line"],
                    "source_kind": "url",
                },
            }
            for c in raw_chunks
        ]
        await ingest_source_document(
            db,
            source.user_id,
            space_id=source.space_id,
            source_id=source.id,
            source_kind="url",
            filename=(page["title"] or page["url"])[:250],
            file_type="html",
            external_path=page["url"],
            canonical_url=page["url"],
            content_hash=page["content_hash"],
            chunks=chunks,
            pending_chunks=pending_chunks,
        )

    if pending_chunks:
        await _embed_chunks_concurrently(pending_chunks)
        db.add_all(pending_chunks)

    if source.title == raw_url and pages[0].get("title"):
        source.title = pages[0]["title"][:250]
    source.status = "ready"
    source.sync_cursor = _sha256(":".join(p["content_hash"] for p in pages))
    source.item_count = len(pages)
    source.error_message = None
    source.last_synced_at = datetime.now(timezone.utc)


async def _sync_github_repo_source(
    db: AsyncSession,
    source: SpaceSource,
    *,
    github_config: Optional[GitHubConfig] = None,
    github_client: Optional[GitHubClient] = None,
) -> None:
    cfg = dict(source.config or {})
    owner = str(cfg.get("owner") or "")
    repo = str(cfg.get("repo") or "")
    path_prefix = str(cfg.get("path_prefix") or "").strip("/")
    include_issues = bool(cfg.get("include_issues"))
    include_prs = bool(cfg.get("include_prs"))
    installation_id = str(cfg["installation_id"]) if cfg.get("installation_id") else None
    if not owner or not repo:
        raise ValueError("GitHub source is missing owner or repository name.")

    gh_cfg = github_config or read_github_config()
    gh_client = github_client or GitHubClient(gh_cfg)

    token = await resolve_github_access_token(
        db,
        gh_client,
        gh_cfg,
        str(source.connection_id) if source.connection_id else None,
        str(source.user_id),
        installation_id,
    )

    repo_meta = await gh_client.get_repo(owner, repo, token=token)
    branch = str(cfg.get("branch") or "").strip() or repo_meta["default_branch"]
    commit_sha = await gh_client.get_branch_head_sha(owner, repo, branch, token=token)
    tree_res = await gh_client.get_recursive_tree(owner, repo, commit_sha, token=token)
    if tree_res.get("truncated") is not False:
        raise ValueError("GitHub tree is incomplete. Existing index retained.")
    tree = tree_res.get("tree")
    if not isinstance(tree, list) or any(
        not isinstance(entry, dict) or not entry.get("type") or not entry.get("path")
        or (entry["type"] == "blob" and not entry.get("sha"))
        for entry in tree
    ):
        raise ValueError("GitHub tree is incomplete. Existing index retained.")

    all_eligible = [
        entry
        for entry in tree
        if entry.get("type") == "blob"
        and should_index_repo_path(str(entry.get("path") or ""), int(entry.get("size") or 0), path_prefix)
    ]
    truncated = len(all_eligible) > MAX_REPO_FILES
    eligible = []
    remaining = MAX_REPO_TOTAL_BYTES
    for entry in all_eligible[:MAX_REPO_FILES]:
        size = int(entry.get("size") or 0)
        if size > remaining:
            if not eligible:
                raise ValueError("Repository index would be incomplete. Narrow the path prefix.")
            truncated = True
            break
        eligible.append(entry)
        remaining -= size

    existing_files = (await db.execute(
        select(Document.id, Document.external_path, Document.content_hash).where(
            Document.source_id == source.id,
            Document.user_id == source.user_id,
            Document.source_kind == "github_file",
        )
    )).fetchall()
    existing_by_path = {row.external_path or "": row for row in existing_files}
    eligible_paths = {str(e["path"]) for e in all_eligible}

    for row in existing_files:
        if (row.external_path or "") not in eligible_paths:
            await db.execute(delete(Document).where(Document.id == row.id))

    to_fetch = [
        entry
        for entry in eligible
        if (existing_by_path.get(str(entry["path"])) is None)
        or (existing_by_path[str(entry["path"])].content_hash != entry.get("sha"))
    ]

    file_contents: Dict[str, str] = {}
    if len(to_fetch) > 20:
        tar_gz = await gh_client.download_tarball(owner, repo, commit_sha, token=token)
        needed = {str(f["path"]) for f in to_fetch}
        extracted = await asyncio.to_thread(
            extract_tar_gz_entries,
            tar_gz,
            lambda rel_path, size: rel_path in needed and size <= MAX_REPO_FILE_BYTES,
        )
        if needed.difference(extracted):
            raise ValueError("GitHub archive is incomplete. Existing index retained.")
        for rel_path, buf in extracted.items():
            if not _looks_binary(buf):
                file_contents[rel_path] = buf.decode("utf-8", errors="replace")
    elif to_fetch:
        sem = asyncio.Semaphore(4)

        async def _fetch_blob(entry: Dict[str, Any]) -> None:
            async with sem:
                text = await gh_client.get_blob_text(owner, repo, str(entry["sha"]), token=token)
                raw_bytes = text.encode("utf-8", errors="replace")
                if not _looks_binary(raw_bytes):
                    file_contents[str(entry["path"])] = text

        await asyncio.gather(*(_fetch_blob(e) for e in to_fetch))

    pending_chunks: List[DocumentChunk] = []
    total_bytes = 0
    for entry in to_fetch:
        entry_path = str(entry["path"])
        text = file_contents.get(entry_path)
        if text is None or not text.strip():
            continue
        total_bytes += len(text.encode("utf-8"))
        if total_bytes > MAX_REPO_TOTAL_BYTES:
            raise ValueError("Repository index would be incomplete. Narrow the path prefix.")

        ext = entry_path.rsplit(".", 1)[-1].lower() if "." in entry_path else "txt"
        canonical_url = f"{repo_meta['html_url']}/blob/{commit_sha}/{entry_path}"
        raw_chunks = chunk_code_or_markdown(text, path=entry_path)
        chunks = [
            {
                "page_number": 1,
                "chunk_text": c["chunk_text"],
                "metadata": {
                    "path": entry_path,
                    "start_line": c["start_line"],
                    "end_line": c["end_line"],
                    "url": f"{canonical_url}#L{c['start_line']}-L{c['end_line']}",
                    "source_kind": "github_file",
                    "repo": f"{owner}/{repo}",
                    "branch": branch,
                    "commit_sha": commit_sha,
                },
            }
            for c in raw_chunks
        ]
        await ingest_source_document(
            db,
            source.user_id,
            space_id=source.space_id,
            source_id=source.id,
            source_kind="github_file",
            filename=entry_path[:255],
            file_type=ext[:50],
            external_path=entry_path,
            canonical_url=canonical_url,
            content_hash=str(entry.get("sha") or ""),
            doc_metadata={"repo": f"{owner}/{repo}", "branch": branch, "commit_sha": commit_sha},
            chunks=chunks,
            pending_chunks=pending_chunks,
        )

    existing_issue_pr_docs = (await db.execute(
        select(Document.id, Document.external_path, Document.content_hash).where(
            Document.source_id == source.id,
            Document.user_id == source.user_id,
            Document.source_kind.in_(["github_issue", "github_pr"]),
        )
    )).fetchall()

    if include_issues or include_prs:
        items = await gh_client.list_issues_and_prs(owner, repo, state="all", limit=30, kind="all", token=token)
        filtered = [
            it for it in items
            if (it["kind"] == "issue" and include_issues) or (it["kind"] == "pr" and include_prs)
        ]
        existing_map = {row.external_path or "": row for row in existing_issue_pr_docs}
        active_keys = {f"{it['kind']}#{it['number']}" for it in filtered}

        for row in existing_issue_pr_docs:
            if (row.external_path or "") not in active_keys:
                await db.execute(delete(Document).where(Document.id == row.id))

        for item in filtered:
            ext_path = f"{item['kind']}#{item['number']}"
            label = "Pull Request" if item["kind"] == "pr" else "Issue"
            body_text = (
                f"# {label} #{item['number']}: {item['title']}\n"
                f"State: {item['state']} | Author: @{item['author']} | Updated: {item['updated_at']}\n\n"
                f"{item.get('body') or ''}"
            )
            content_hash = _sha256(body_text)
            prev = existing_map.get(ext_path)
            if prev and prev.content_hash == content_hash:
                continue

            src_kind = "github_pr" if item["kind"] == "pr" else "github_issue"
            raw_chunks = chunk_code_or_markdown(body_text, path=ext_path)
            chunks = [
                {
                    "page_number": 1,
                    "chunk_text": c["chunk_text"],
                    "metadata": {
                        "path": ext_path,
                        "url": item["html_url"],
                        "source_kind": src_kind,
                        "number": item["number"],
                    },
                }
                for c in raw_chunks
            ]
            short_label = "PR" if item["kind"] == "pr" else "Issue"
            await ingest_source_document(
                db,
                source.user_id,
                space_id=source.space_id,
                source_id=source.id,
                source_kind=src_kind,
                filename=f"{short_label} #{item['number']}: {item['title']}"[:255],
                file_type="md",
                external_path=ext_path,
                canonical_url=item["html_url"],
                content_hash=content_hash,
                doc_metadata={"repo": f"{owner}/{repo}", "number": item["number"], "state": item["state"]},
                chunks=chunks,
                pending_chunks=pending_chunks,
            )
    elif existing_issue_pr_docs:
        await db.execute(
            delete(Document).where(
                Document.source_id == source.id,
                Document.user_id == source.user_id,
                Document.source_kind.in_(["github_issue", "github_pr"]),
            )
        )

    if pending_chunks:
        await _embed_chunks_concurrently(pending_chunks)
        db.add_all(pending_chunks)

    item_count = await db.scalar(
        select(func.count(Document.id)).where(
            Document.source_id == source.id,
            Document.user_id == source.user_id,
        )
    )
    source.config = {
        **cfg,
        "owner": repo_meta["owner"],
        "repo": repo_meta["repo"],
        "branch": branch,
        "is_private": repo_meta["private"],
        "html_url": repo_meta["html_url"],
        "truncated": truncated,
    }
    source.status = "partial" if truncated else "ready"
    source.sync_cursor = commit_sha
    source.item_count = int(item_count or 0)
    source.error_message = None
    source.last_synced_at = datetime.now(timezone.utc)


async def sync_space_source(
    db: AsyncSession,
    *,
    source_id: str,
    user_id: str,
    github_config: Optional[GitHubConfig] = None,
    github_client: Optional[GitHubClient] = None,
    crawl_fn=crawl_url_source,
) -> None:
    try:
        sid = uuid.UUID(str(source_id))
        uid = uuid.UUID(str(user_id))
    except ValueError:
        return

    source = await db.scalar(
        select(SpaceSource).where(
            SpaceSource.id == sid, SpaceSource.user_id == uid,
            SpaceSource.kind.in_(("note", "url", "github_repo")), SpaceSource.status != "disconnected",
        ).execution_options(populate_existing=True).with_for_update()
    )
    if not source:
        return

    # Each attempt claims a distinct revision, including overlapping worker retries.
    source.updated_at = datetime.now(timezone.utc)
    source.status = "syncing"
    source.error_message = None
    await db.commit()
    revision = source.updated_at
    db.expunge(source)
    # Keep the snapshot detached while ingest flushes documents. Publish both
    # together only if no edit, disconnection or later attempt won the race.
    claim = select(SpaceSource.id).where(
        SpaceSource.id == sid, SpaceSource.user_id == uid,
        SpaceSource.updated_at == revision, SpaceSource.status == "syncing",
    ).with_for_update()

    try:
        if source.kind == "note":
            await _sync_note_source(db, source)
        elif source.kind == "url":
            await _sync_url_source(db, source, crawl_fn=crawl_fn)
        elif source.kind == "github_repo":
            await _sync_github_repo_source(
                db, source, github_config=github_config, github_client=github_client,
            )
        if await db.scalar(claim) is None:
            await db.rollback()
            return
        db.add(source)
        await db.commit()
    except Exception as exc:
        await db.rollback()
        if await db.scalar(claim) is None:
            await db.rollback()
            return
        fresh = await db.get(SpaceSource, sid)
        if fresh:
            fresh.status = "error"
            fresh.error_message = str(exc)[:500]
            await db.commit()
        if isinstance(exc, GitHubApiError) and not exc.retryable:
            return
        raise


class SourceSyncScheduler:
    def __init__(self, *, prefer_inline: bool = False):
        self.prefer_inline = prefer_inline
        self._in_flight: set[str] = set()
        self._pending: set[str] = set()
        self._tasks: set[asyncio.Task] = set()

    async def _run_in_process(self, source_id: str, user_id: str) -> None:
        try:
            while True:
                self._pending.discard(source_id)
                try:
                    async with AsyncSessionLocal() as db:
                        await sync_space_source(db, source_id=source_id, user_id=user_id)
                except Exception as exc:
                    logger.warning("[source-sync] background fallback sync failed (%s): %s", source_id, exc)
                if source_id not in self._pending:
                    return
        finally:
            self._in_flight.discard(source_id)
            self._pending.discard(source_id)

    async def schedule(self, source_id: str, user_id: str) -> Dict[str, str]:
        if not self.prefer_inline:
            queued = await enqueue_source_sync_task({"source_id": str(source_id), "user_id": str(user_id)})
            if queued:
                return {"mode": "queued"}
        if source_id in self._in_flight:
            self._pending.add(source_id)
            return {"mode": "in_process"}
        self._in_flight.add(source_id)
        task = asyncio.create_task(self._run_in_process(str(source_id), str(user_id)))
        self._tasks.add(task)
        task.add_done_callback(self._tasks.discard)
        return {"mode": "in_process"}

    async def sync_now(self, db: AsyncSession, source_id: str, user_id: str) -> None:
        await sync_space_source(db, source_id=str(source_id), user_id=str(user_id))

    async def close(self) -> None:
        tasks = list(self._tasks)
        for task in tasks:
            task.cancel()
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=True)


source_sync_scheduler = SourceSyncScheduler()
