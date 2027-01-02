import uuid
from typing import Any, Dict
from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import JSONResponse
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select, desc, text

from app.db.database import get_db
from app.db.models import Document, User, SpaceSource, ExternalConnection
from app.api.auth import get_current_user
from app.core.jobs import retry_file_index
from app.services.attachment_cleanup import clean_queued_attachments, queue_attachment_cleanup
from app.services.github_client import parse_github_repo_input
from app.services.source_queue import queue_source
from app.tools.web_search import _validate_public_url

from app.api.space_access import _get_owned_space, _serialize_source


router = APIRouter()

@router.get("/{space_id}/sources")
async def list_space_sources(
    space_id: str,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    space = await _get_owned_space(space_id, current_user.id, db)
    rows = (await db.scalars(
        select(SpaceSource)
        .where(SpaceSource.space_id == space.id, SpaceSource.user_id == current_user.id)
        .order_by(desc(SpaceSource.created_at))
    )).all()
    return [_serialize_source(r) for r in rows]


@router.get("/{space_id}/source-status")
async def get_source_status(
    space_id: str,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    space = await _get_owned_space(space_id, current_user.id, db)
    rows = await db.execute(
        select(SpaceSource.id, SpaceSource.status, SpaceSource.updated_at)
        .where(SpaceSource.space_id == space.id, SpaceSource.user_id == current_user.id)
    )
    return [{"id": str(row.id), "status": row.status, "updated_at": row.updated_at.isoformat()} for row in rows]


@router.post("/{space_id}/sources")
async def create_space_source(
    space_id: str,
    request: Request,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    space = await _get_owned_space(space_id, current_user.id, db)
    try:
        body = await request.json()
    except Exception:
        raise HTTPException(400, "Invalid JSON body.") from None
    if not isinstance(body, dict):
        raise HTTPException(400, "Invalid JSON body.")
    kind = str(body.get("kind") or "")
    if kind not in ("note", "url", "github_repo"):
        raise HTTPException(400, "Unsupported source kind. Use 'note', 'url', or 'github_repo'.")

    if kind == "note":
        title = str(body.get("title") or "").strip()[:255]
        content = str(body.get("content") or "")
        if not title:
            raise HTTPException(400, "Note title is required.")
        if not content.strip():
            raise HTTPException(400, "Note content cannot be empty.")
        if len(content) > 100_000:
            raise HTTPException(400, "Note content exceeds 100,000 characters.")

        src = SpaceSource(
            user_id=current_user.id,
            space_id=space.id,
            kind="note",
            title=title,
            config={"content": content},
            item_count=0,
        )
        await queue_source(db, src)
        return JSONResponse(status_code=201, content=_serialize_source(src))

    if kind == "url":
        raw_url = str(body.get("url") or "").strip()
        try:
            valid_url = _validate_public_url(raw_url)
        except Exception as exc:
            raise HTTPException(400, str(exc) or "Invalid URL.")
        crawl_mode = "docs_prefix" if body.get("crawl_mode") == "docs_prefix" else "page"
        max_pages = min(15, max(1, int(body.get("max_pages") or 15)))
        title = str(body.get("title") or "").strip()[:255] or valid_url[:255]

        src = SpaceSource(
            user_id=current_user.id,
            space_id=space.id,
            kind="url",
            title=title,
            config={"url": valid_url, "crawl_mode": crawl_mode, "max_pages": max_pages},
            item_count=0,
        )
        await queue_source(db, src)
        return JSONResponse(status_code=202, content=_serialize_source(src))

    # github_repo
    if isinstance(body.get("url"), str) and body["url"].strip():
        parsed = parse_github_repo_input(body["url"])
    elif isinstance(body.get("owner"), str) and isinstance(body.get("repo"), str):
        parsed = parse_github_repo_input(f"{body['owner'].strip()}/{body['repo'].strip()}")
    else:
        parsed = None
    if not parsed:
        raise HTTPException(400, "Provide a valid GitHub repository URL or owner/repo.")

    connection_id = None
    if isinstance(body.get("connection_id"), str) and body["connection_id"].strip():
        try:
            cid = uuid.UUID(body["connection_id"].strip())
        except ValueError:
            raise HTTPException(400, "Invalid connection_id")
        conn = await db.scalar(
            select(ExternalConnection).where(
                ExternalConnection.id == cid,
                ExternalConnection.user_id == current_user.id,
                ExternalConnection.provider == "github",
            )
        )
        if not conn:
            raise HTTPException(404, "GitHub connection not found.")
        connection_id = cid

    branch = (
        body["branch"].strip()
        if isinstance(body.get("branch"), str) and body["branch"].strip()
        else parsed.get("branch", "")
    )
    raw_prefix = (
        body["path_prefix"].strip()
        if isinstance(body.get("path_prefix"), str) and body["path_prefix"].strip()
        else parsed.get("path_prefix", "")
    )
    path_prefix = raw_prefix.strip("/")
    if ".." in path_prefix:
        raise HTTPException(400, "Invalid path prefix.")

    dup = (await db.execute(
        text("""
            SELECT id FROM space_sources
            WHERE space_id = :sid AND user_id = :uid AND kind = 'github_repo'
              AND lower(config->>'owner') = lower(:owner)
              AND lower(config->>'repo') = lower(:repo)
              AND COALESCE(config->>'branch', '') = :branch
              AND COALESCE(config->>'path_prefix', '') = :prefix
        """),
        {
            "sid": space.id,
            "uid": current_user.id,
            "owner": parsed["owner"],
            "repo": parsed["repo"],
            "branch": branch,
            "prefix": path_prefix,
        },
    )).first()
    if dup:
        raise HTTPException(409, "This GitHub repository source is already attached to this Space.")

    title = f"{parsed['owner']}/{parsed['repo']}{f'/{path_prefix}' if path_prefix else ''}"[:255]
    cfg: Dict[str, Any] = {
        "owner": parsed["owner"],
        "repo": parsed["repo"],
        "branch": branch,
        "path_prefix": path_prefix,
        "include_issues": bool(body.get("include_issues")),
        "include_prs": bool(body.get("include_prs")),
    }
    if isinstance(body.get("installation_id"), str) and body["installation_id"].strip():
        cfg["installation_id"] = body["installation_id"].strip()

    src = SpaceSource(
        user_id=current_user.id,
        space_id=space.id,
        connection_id=connection_id,
        kind="github_repo",
        title=title,
        config=cfg,
        item_count=0,
    )
    await queue_source(db, src)
    return JSONResponse(status_code=202, content=_serialize_source(src))


async def _editable_source(db, sid, space_id, user_id):
    src = await db.scalar(
        select(SpaceSource).where(
            SpaceSource.id == sid,
            SpaceSource.space_id == space_id,
            SpaceSource.user_id == user_id,
        ).with_for_update()
    )
    if not src:
        raise HTTPException(404, "Source not found in this space")

    if src.kind == "file":
        raise HTTPException(400, "Uploaded files cannot be re-synced.")
    if src.status == "disconnected":
        raise HTTPException(409, "Reconnect GitHub before syncing this repository.")

    return src


@router.patch("/{space_id}/sources/{source_id}")
async def update_space_source(
    space_id: str,
    source_id: str,
    request: Request,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    space = await _get_owned_space(space_id, current_user.id, db)
    try:
        sid = uuid.UUID(str(source_id))
    except ValueError:
        raise HTTPException(400, "Invalid source ID")

    try:
        body = await request.json()
    except Exception:
        raise HTTPException(400, "Invalid JSON body.") from None
    if not isinstance(body, dict):
        raise HTTPException(400, "Invalid JSON body.")

    src = await _editable_source(db, sid, space.id, current_user.id)
    if isinstance(body.get("title"), str) and body["title"].strip():
        src.title = body["title"].strip()[:255]
    next_cfg = dict(src.config or {})

    if src.kind == "note":
        if "content" in body and isinstance(body["content"], str):
            if not body["content"].strip():
                raise HTTPException(400, "Note content cannot be empty.")
            if len(body["content"]) > 100_000:
                raise HTTPException(400, "Note content exceeds 100,000 characters.")
            next_cfg["content"] = body["content"]
        src.config = next_cfg
        await queue_source(db, src)
        return _serialize_source(src)

    if src.kind == "url":
        if body.get("crawl_mode") in ("page", "docs_prefix"):
            next_cfg["crawl_mode"] = body["crawl_mode"]
        if isinstance(body.get("max_pages"), (int, float)):
            next_cfg["max_pages"] = min(15, max(1, int(body["max_pages"])))
    elif src.kind == "github_repo":
        if isinstance(body.get("branch"), str):
            next_cfg["branch"] = body["branch"].strip()
        if isinstance(body.get("path_prefix"), str):
            cleaned = body["path_prefix"].strip().strip("/")
            if ".." in cleaned:
                raise HTTPException(400, "Invalid path prefix.")
            next_cfg["path_prefix"] = cleaned
        if "include_issues" in body:
            next_cfg["include_issues"] = bool(body["include_issues"])
        if "include_prs" in body:
            next_cfg["include_prs"] = bool(body["include_prs"])

    src.config = next_cfg
    await queue_source(db, src)
    return JSONResponse(status_code=202, content=_serialize_source(src))


@router.delete("/{space_id}/sources/{source_id}")
async def delete_space_source(
    space_id: str,
    source_id: str,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    space = await _get_owned_space(space_id, current_user.id, db)
    try:
        sid = uuid.UUID(str(source_id))
    except ValueError:
        raise HTTPException(400, "Invalid source ID")

    src = await db.scalar(
        select(SpaceSource).where(
            SpaceSource.id == sid,
            SpaceSource.space_id == space.id,
            SpaceSource.user_id == current_user.id,
        )
    )
    if not src:
        raise HTTPException(404, "Source not found in this space")

    keys = list((await db.scalars(
        select(Document.storage_key).where(
            Document.source_id == sid,
            Document.user_id == current_user.id,
            Document.storage_key.isnot(None),
        )
    )).all())
    await db.delete(src)
    queued = await queue_attachment_cleanup(db, keys)
    await db.commit()
    await clean_queued_attachments(queued)
    return {"status": "deleted", "source_id": source_id}


@router.post("/{space_id}/sources/{source_id}/sync")
async def sync_space_source_endpoint(
    space_id: str,
    source_id: str,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    space = await _get_owned_space(space_id, current_user.id, db)
    try:
        sid = uuid.UUID(str(source_id))
    except ValueError:
        raise HTTPException(400, "Invalid source ID")

    src = await db.scalar(
        select(SpaceSource).where(
            SpaceSource.id == sid,
            SpaceSource.space_id == space.id,
            SpaceSource.user_id == current_user.id,
        ).with_for_update()
    )
    if not src:
        raise HTTPException(404, "Source not found in this space")

    if src.kind == "file":
        if src.status != "error":
            raise HTTPException(400, "Only failed file uploads can be re-indexed.")
        next_cfg = dict(src.config or {})
        next_cfg.pop("index_progress", None)
        src.config = next_cfg
        src.status = "queued"
        src.error_message = None
        await db.commit()
        await db.refresh(src)
        await retry_file_index(str(src.id), str(current_user.id))
        return JSONResponse(status_code=202, content=_serialize_source(src))

    if src.status == "disconnected":
        raise HTTPException(409, "Reconnect GitHub before syncing this repository.")

    await queue_source(db, src)
    return JSONResponse(status_code=202, content=_serialize_source(src))
