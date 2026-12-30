import re
import uuid
from pathlib import Path
from typing import Any, Dict, List, Literal, Optional
from fastapi import APIRouter, Depends, HTTPException, Request, UploadFile, File
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select, desc, func, text

from app.core.jobs import enqueue_file_index
from app.db.database import get_db
from app.db.chat_history import visible_chat_session
from app.db.models import (
    Space, Session as DbSession, Document, DocumentChunk, Message, User,
    SpaceSource, ExternalConnection,
)
from app.api.auth import get_current_user
from app.services.attachment_cleanup import clean_queued_attachments, queue_attachment_cleanup
from app.services.attachment_storage import attachments_from, delete_stored_attachments
from app.services.provider_connections import available_models
from app.services.document_ingest import SUPPORTED_DOC_EXTENSIONS
from app.services.file_index import stage_space_file
from app.services.github_client import parse_github_repo_input
from app.services.source_sync import source_sync_scheduler
from app.services.space_progress import (
    clear_space_progress,
    delete_progress_item,
    exclusive_sessions_for_progress,
    list_space_progress,
    serialize_progress_item,
    update_progress_item,
    upsert_space_progress,
)
from app.tools.web_search import _validate_public_url

router = APIRouter(prefix="/spaces", tags=["spaces"])
MAX_SPACE_INSTRUCTION_LENGTH = 30_000
MAX_UPLOAD_FILE_BYTES = 150 * 1024 * 1024
UPLOAD_SIZE_ERROR = "Files in one upload can total up to 150 MiB. Upload large files separately."
UPLOAD_ID = re.compile(r"[a-zA-Z0-9_-]{16,80}")
upload_progress: dict[tuple[uuid.UUID, uuid.UUID, str], dict[str, Any]] = {}


SpaceIconName = Literal[
    "folder", "book", "briefcase", "graduation", "flask", "palette", "code", "idea",
    "chart", "calendar", "globe", "rocket", "heart", "music", "camera", "tools",
]


class SpaceCreateRequest(BaseModel):
    name: str = Field(..., min_length=1, max_length=120)
    icon: SpaceIconName = "folder"
    description: str = Field(default="", max_length=1000)
    system_instruction: str = Field(default="", max_length=MAX_SPACE_INSTRUCTION_LENGTH)
    always_search_kb: bool = True
    strict_kb_only: bool = False


class SpaceUpdateRequest(BaseModel):
    name: Optional[str] = Field(default=None, min_length=1, max_length=120)
    icon: Optional[SpaceIconName] = None
    default_model_id: str | None = Field(default=None, min_length=1, max_length=250)
    description: Optional[str] = Field(default=None, max_length=1000)
    system_instruction: Optional[str] = Field(default=None, max_length=MAX_SPACE_INSTRUCTION_LENGTH)
    always_search_kb: Optional[bool] = None
    strict_kb_only: Optional[bool] = None


ProgressLevel = Literal["planned", "introduced", "practicing", "covered", "independent"]


class SpaceProgressUpsertRequest(BaseModel):
    topic: str = Field(..., min_length=1, max_length=160)
    level: ProgressLevel = "introduced"
    section: str = Field(default="", max_length=120)
    notes: str = Field(default="", max_length=1000)
    next_step: str = Field(default="", max_length=300)
    topic_key: Optional[str] = Field(default=None, max_length=120)


class SpaceProgressPatchRequest(BaseModel):
    topic: Optional[str] = Field(default=None, min_length=1, max_length=160)
    level: Optional[ProgressLevel] = None
    section: Optional[str] = Field(default=None, max_length=120)
    notes: Optional[str] = Field(default=None, max_length=1000)
    next_step: Optional[str] = Field(default=None, max_length=300)


def _normalize_kb_flags(always_search_kb: bool, strict_kb_only: bool) -> tuple[bool, bool]:
    """Keeps Space KB flags consistent: strict KB-only always requires searching KB first."""
    if strict_kb_only:
        return True, True
    if not always_search_kb:
        return False, False
    return True, False


async def _get_owned_space(space_id: str, user_id, db: AsyncSession) -> Space:
    try:
        sid = uuid.UUID(str(space_id))
    except ValueError:
        raise HTTPException(status_code=400, detail="Invalid space ID")

    res = await db.execute(
        select(Space).where((Space.id == sid) & (Space.user_id == user_id))
    )
    space = res.scalar_one_or_none()
    if not space:
        raise HTTPException(status_code=404, detail="Space not found")
    return space


def _serialize_source(row: SpaceSource, document_id: Optional[str] = None) -> Dict[str, Any]:
    out = {
        "id": str(row.id),
        "space_id": str(row.space_id),
        "connection_id": str(row.connection_id) if row.connection_id else None,
        "kind": row.kind,
        "title": row.title,
        "config": row.config or {},
        "status": row.status,
        "sync_cursor": row.sync_cursor,
        "item_count": int(row.item_count or 0),
        "error_message": row.error_message,
        "last_synced_at": row.last_synced_at.isoformat() if row.last_synced_at else None,
        "created_at": row.created_at.isoformat(),
        "updated_at": row.updated_at.isoformat(),
    }
    if document_id:
        out["document_id"] = document_id
    return out


@router.get("")
async def list_spaces(
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    latest_id = (
        select(DbSession.id)
        .where(visible_chat_session(current_user.id, space_id=Space.id))
        .order_by(DbSession.updated_at.desc(), DbSession.id.desc())
        .limit(1)
        .correlate(Space)
        .scalar_subquery()
    )
    file_count = (
        select(func.count(Document.id))
        .where(
            Document.space_id == Space.id,
            Document.user_id == current_user.id,
            Document.source_kind == "file",
        )
        .correlate(Space)
        .scalar_subquery()
    )
    source_count = (
        select(func.count(SpaceSource.id))
        .where(SpaceSource.space_id == Space.id, SpaceSource.user_id == current_user.id)
        .correlate(Space)
        .scalar_subquery()
    )
    stmt = (
        select(Space, DbSession, file_count, source_count)
        .outerjoin(DbSession, DbSession.id == latest_id)
        .where(Space.user_id == current_user.id)
        .order_by(desc(Space.updated_at))
    )
    return [
        {
            "id": str(space.id),
            "name": space.name,
            "icon": space.icon,
            "default_model_id": space.default_model_id,
            "description": space.description,
            "always_search_kb": bool(space.always_search_kb),
            "strict_kb_only": bool(space.strict_kb_only),
            "file_count": count,
            "source_count": s_count,
            "latest_chat": {
                "id": str(chat.id),
                "title": chat.title,
                "updated_at": chat.updated_at.isoformat(),
            } if chat else None,
            "updated_at": space.updated_at.isoformat(),
            "activity_at": max(space.updated_at, chat.updated_at).isoformat()
            if chat else space.updated_at.isoformat(),
        }
        for space, chat, count, s_count in await db.execute(stmt)
    ]


@router.post("")
async def create_space(
    req: SpaceCreateRequest,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    always_kb, strict_kb = _normalize_kb_flags(req.always_search_kb, req.strict_kb_only)
    space = Space(
        user_id=current_user.id,
        name=req.name.strip(),
        icon=req.icon,
        description=(req.description or "").strip(),
        system_instruction=(req.system_instruction or "").strip(),
        always_search_kb=always_kb,
        strict_kb_only=strict_kb,
    )
    db.add(space)
    await db.commit()
    await db.refresh(space)
    return {
        "id": str(space.id),
        "name": space.name,
        "icon": space.icon,
        "default_model_id": space.default_model_id,
        "description": space.description,
        "system_instruction": space.system_instruction,
        "always_search_kb": bool(space.always_search_kb),
        "strict_kb_only": bool(space.strict_kb_only),
        "sessions": [],
        "created_at": space.created_at.isoformat(),
        "updated_at": space.updated_at.isoformat(),
    }


SPACE_PREVIEW_LIMIT = 5


@router.get("/{space_id}")
async def get_space_detail(
    space_id: str,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    space = await _get_owned_space(space_id, current_user.id, db)

    files_res = await db.execute(
        select(Document, func.count(DocumentChunk.id))
        .outerjoin(DocumentChunk, DocumentChunk.document_id == Document.id)
        .where(
            (Document.space_id == space.id)
            & (Document.user_id == current_user.id)
            & (Document.source_kind == "file")
        )
        .group_by(Document.id)
        .order_by(desc(Document.created_at))
    )
    docs = files_res.all()

    source_rows = list((await db.scalars(
        select(SpaceSource)
        .where(SpaceSource.space_id == space.id, SpaceSource.user_id == current_user.id)
        .order_by(desc(SpaceSource.created_at))
    )).all())
    doc_id_by_source_id = {str(doc.source_id): str(doc.id) for doc, _ in docs if doc.source_id}

    sessions_res = await db.execute(
        select(DbSession)
        .where(visible_chat_session(current_user.id, space_id=space.id))
        .order_by(desc(DbSession.updated_at), desc(DbSession.id))
        .limit(SPACE_PREVIEW_LIMIT + 1)
    )
    all_preview_rows = sessions_res.scalars().all()
    sessions_has_more = len(all_preview_rows) > SPACE_PREVIEW_LIMIT
    sessions = all_preview_rows[:SPACE_PREVIEW_LIMIT]

    doc_items = []
    for doc, chunk_count in docs:
        meta = doc.meta or {}
        item = {
            "id": str(doc.id),
            "source_id": str(doc.source_id) if doc.source_id else None,
            "filename": doc.filename,
            "file_type": doc.file_type,
            "total_pages": doc.total_pages,
            "chunks_count": chunk_count,
            "created_at": doc.created_at.isoformat(),
        }
        if meta.get("ocr_used"):
            item["ocr_used"] = True
        if isinstance(meta.get("ocr_warnings"), list):
            item["ocr_warnings"] = meta["ocr_warnings"]
        doc_items.append(item)

    return {
        "space": {
            "id": str(space.id),
            "name": space.name,
            "icon": space.icon,
            "default_model_id": space.default_model_id,
            "description": space.description,
            "system_instruction": space.system_instruction,
            "always_search_kb": bool(space.always_search_kb),
            "strict_kb_only": bool(space.strict_kb_only),
            "created_at": space.created_at.isoformat(),
            "updated_at": space.updated_at.isoformat(),
        },
        "files": doc_items,
        "sources": [_serialize_source(s, doc_id_by_source_id.get(str(s.id))) for s in source_rows],
        "sessions": [
            {
                "id": str(s.id),
                "title": s.title,
                "space_id": str(space.id),
                "created_at": s.created_at.isoformat(),
                "updated_at": s.updated_at.isoformat(),
            }
            for s in sessions
        ],
        "sessions_has_more": sessions_has_more,
    }


@router.patch("/{space_id}")
async def update_space(
    space_id: str,
    req: SpaceUpdateRequest,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    space = await _get_owned_space(space_id, current_user.id, db)

    if req.name is not None:
        clean_name = req.name.strip()
        if not clean_name:
            raise HTTPException(status_code=400, detail="Space name cannot be empty")
        space.name = clean_name
    if req.icon is not None:
        space.icon = req.icon
    if "default_model_id" in req.model_fields_set:
        if req.default_model_id and not any(
            model.id == req.default_model_id for model in await available_models(db, current_user.id)
        ):
            raise HTTPException(422, "Choose an available model for this Space.")
        space.default_model_id = req.default_model_id
    if req.description is not None:
        space.description = req.description.strip()
    if req.system_instruction is not None:
        space.system_instruction = req.system_instruction.strip()
    if req.always_search_kb is not None or req.strict_kb_only is not None:
        next_always = req.always_search_kb if req.always_search_kb is not None else bool(space.always_search_kb)
        next_strict = req.strict_kb_only if req.strict_kb_only is not None else bool(space.strict_kb_only)
        # If caller explicitly turned off always_search_kb without explicitly turning on strict_kb_only, turn both off.
        if req.always_search_kb is False and req.strict_kb_only is not True:
            next_strict = False
        space.always_search_kb, space.strict_kb_only = _normalize_kb_flags(next_always, next_strict)

    await db.commit()
    await db.refresh(space)
    return {
        "id": str(space.id),
        "name": space.name,
        "icon": space.icon,
        "default_model_id": space.default_model_id,
        "description": space.description,
        "system_instruction": space.system_instruction,
        "always_search_kb": bool(space.always_search_kb),
        "strict_kb_only": bool(space.strict_kb_only),
        "created_at": space.created_at.isoformat(),
        "updated_at": space.updated_at.isoformat(),
    }


@router.delete("/{space_id}")
async def delete_space(
    space_id: str,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    from app.core import active_streams
    from app.services.memory_service import cleanup_session_memories

    space = await _get_owned_space(space_id, current_user.id, db)
    session_ids = list(await db.scalars(select(DbSession.id).where(DbSession.space_id == space.id)))
    for sid in session_ids:
        active_streams.cancel_for_deleted_session(str(sid))
        await cleanup_session_memories(session_id=sid, user_id=current_user.id, db=db, space_id=space.id)
    sessions = select(DbSession.id).where(DbSession.space_id == space.id)
    storage_keys = list(await db.scalars(select(Document.storage_key).where(
        (Document.space_id == space.id) | Document.session_id.in_(sessions)
    )))
    message_metas = await db.scalars(select(Message.meta).where(Message.session_id.in_(sessions)))
    storage_keys.extend(item.get("storage_key") for meta in message_metas for item in attachments_from(meta))
    await db.delete(space)
    queued = await queue_attachment_cleanup(db, storage_keys)
    await db.commit()
    await clean_queued_attachments(queued)
    return {"status": "deleted", "space_id": space_id}


@router.get("/{space_id}/files/progress/{upload_id}")
async def get_file_upload_progress(
    space_id: uuid.UUID, upload_id: str, current_user: User = Depends(get_current_user),
):
    key = (current_user.id, space_id, upload_id)
    return JSONResponse(upload_progress.get(key), headers={"Cache-Control": "no-store"})


@router.post("/{space_id}/files")
async def upload_space_file(
    space_id: str,
    file: Optional[UploadFile] = File(None),
    files: Optional[List[UploadFile]] = File(None),
    upload_id: Optional[str] = None,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    space = await _get_owned_space(space_id, current_user.id, db)
    if upload_id is not None and not UPLOAD_ID.fullmatch(upload_id):
        raise HTTPException(status_code=400, detail="Invalid upload ID.")
    uploads: List[UploadFile] = []
    if files:
        uploads.extend(files)
    if file:
        uploads.append(file)
    if not uploads:
        raise HTTPException(status_code=400, detail="No files provided.")
    if len(uploads) > 10:
        raise HTTPException(status_code=400, detail="Maximum 10 files can be uploaded at a time.")

    validated_uploads = []
    total_size = 0
    for item in uploads:
        filename = Path(item.filename or "document").name
        size = item.size
        if size is None:
            # FastAPI normally provides the parsed size. Bound reads if it is unavailable.
            size = len(await item.read(MAX_UPLOAD_FILE_BYTES - total_size + 1))
            await item.seek(0)
        if not size:
            raise HTTPException(status_code=400, detail=f"File '{filename}' is empty.")
        total_size += size
        if total_size > MAX_UPLOAD_FILE_BYTES:
            raise HTTPException(status_code=413, detail=UPLOAD_SIZE_ERROR)
        ext = filename.split(".")[-1].lower() if "." in filename else ""
        if ext not in SUPPORTED_DOC_EXTENSIONS:
            raise HTTPException(
                status_code=400,
                detail=f"Unsupported file type '{filename}' (.{ext}). Supported: {', '.join(sorted(SUPPORTED_DOC_EXTENSIONS))}",
            )

        validated_uploads.append((filename, item))

    uploaded_items = []
    storage_keys = []
    key = (current_user.id, space.id, upload_id) if upload_id else None
    if key is not None and key in upload_progress:
        raise HTTPException(status_code=409, detail="This upload is already processing.")

    try:
        if key is not None:
            upload_progress[key] = {"stage": "storing"}
        for filename, item in validated_uploads:
            ext = filename.rsplit(".", 1)[-1].lower()
            uploaded_items.append(await stage_space_file(
                db, current_user.id, space.id, filename, ext, await item.read(), storage_keys,
            ))
        await db.commit()
    except Exception:
        await db.rollback()
        await delete_stored_attachments(storage_keys)
        raise
    finally:
        if key is not None:
            upload_progress.pop(key, None)
    for item in uploaded_items:
        await enqueue_file_index(item["source_id"], str(current_user.id))
    payload = {"uploaded": uploaded_items, "count": len(uploaded_items)}
    if len(uploaded_items) == 1:
        payload.update(uploaded_items[0])
    else:
        payload["filename"] = f"{len(uploaded_items)} files"
    return JSONResponse(payload, status_code=202)


@router.delete("/{space_id}/files/{document_id}")
async def delete_space_file(
    space_id: str,
    document_id: str,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    space = await _get_owned_space(space_id, current_user.id, db)
    try:
        did = uuid.UUID(str(document_id))
    except ValueError:
        raise HTTPException(status_code=400, detail="Invalid document ID")

    res = await db.execute(
        select(Document).where(
            (Document.id == did) & (Document.space_id == space.id) & (Document.user_id == current_user.id)
        )
    )
    doc = res.scalar_one_or_none()
    if not doc:
        raise HTTPException(status_code=404, detail="Document not found in this space")

    storage_key = doc.storage_key
    source_id = doc.source_id
    await db.delete(doc)
    await db.flush()
    if source_id:
        remaining = await db.scalar(select(func.count(Document.id)).where(Document.source_id == source_id))
        if not remaining:
            src = await db.scalar(select(SpaceSource).where(SpaceSource.id == source_id, SpaceSource.kind == "file"))
            if src:
                await db.delete(src)
    queued = await queue_attachment_cleanup(db, [storage_key])
    await db.commit()
    await clean_queued_attachments(queued)
    return {"status": "deleted", "document_id": document_id}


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
            status="queued",
            item_count=0,
        )
        db.add(src)
        await db.commit()
        await source_sync_scheduler.schedule(str(src.id), str(current_user.id))
        await db.refresh(src)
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
            status="queued",
            item_count=0,
        )
        db.add(src)
        await db.commit()
        await db.refresh(src)
        await source_sync_scheduler.schedule(str(src.id), str(current_user.id))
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
        status="queued",
        item_count=0,
    )
    db.add(src)
    await db.commit()
    await db.refresh(src)
    await source_sync_scheduler.schedule(str(src.id), str(current_user.id))
    return JSONResponse(status_code=202, content=_serialize_source(src))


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

    src = await db.scalar(
        select(SpaceSource).where(
            SpaceSource.id == sid,
            SpaceSource.space_id == space.id,
            SpaceSource.user_id == current_user.id,
        )
    )
    if not src:
        raise HTTPException(404, "Source not found in this space")

    try:
        body = await request.json()
    except Exception:
        raise HTTPException(400, "Invalid JSON body.") from None
    if not isinstance(body, dict):
        raise HTTPException(400, "Invalid JSON body.")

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
        src.status = "queued"
        await db.commit()
        await source_sync_scheduler.schedule(str(src.id), str(current_user.id))
        await db.refresh(src)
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
    src.status = "queued"
    src.error_message = None
    await db.commit()
    await db.refresh(src)
    await source_sync_scheduler.schedule(str(src.id), str(current_user.id))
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
        )
    )
    if not src:
        raise HTTPException(404, "Source not found in this space")
    if src.kind == "file":
        raise HTTPException(400, "Uploaded files cannot be re-synced.")
    if src.status == "disconnected":
        raise HTTPException(409, "Reconnect GitHub before syncing this repository.")

    src.status = "queued"
    src.error_message = None
    await db.commit()
    await source_sync_scheduler.schedule(str(src.id), str(current_user.id))
    await db.refresh(src)
    return JSONResponse(status_code=202, content=_serialize_source(src))


@router.get("/{space_id}/progress")
async def get_space_progress_endpoint(
    space_id: str,
    section: Optional[str] = None,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    space = await _get_owned_space(space_id, current_user.id, db)
    rows = await list_space_progress(db, current_user.id, space.id, section=section, limit=100)
    exclusive_map = await exclusive_sessions_for_progress(db, [r.id for r in rows])
    return {
        "items": [
            serialize_progress_item(
                r,
                exclusive_session_id=exclusive_map[r.id] if r.id in exclusive_map else (
                    str(r.source_session_id) if r.source_session_id else None
                ),
            )
            for r in rows
        ]
    }


@router.post("/{space_id}/progress")
async def upsert_space_progress_endpoint(
    space_id: str,
    req: SpaceProgressUpsertRequest,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    space = await _get_owned_space(space_id, current_user.id, db)
    if not req.topic.strip():
        raise HTTPException(status_code=422, detail="Topic cannot be blank.")
    saved = await upsert_space_progress(
        db=db,
        user_id=current_user.id,
        space_id=space.id,
        items=[req.model_dump()],
        fuzzy_match=False,
    )
    if not saved:
        raise HTTPException(status_code=400, detail="Could not save progress item.")
    await db.commit()
    await db.refresh(saved[0])
    return JSONResponse(status_code=201, content=serialize_progress_item(saved[0]))


@router.patch("/{space_id}/progress/{progress_id}")
async def patch_space_progress_endpoint(
    space_id: str,
    progress_id: str,
    req: SpaceProgressPatchRequest,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    space = await _get_owned_space(space_id, current_user.id, db)
    try:
        pid = uuid.UUID(str(progress_id))
    except ValueError:
        raise HTTPException(status_code=400, detail="Invalid progress ID")
    try:
        updated = await update_progress_item(
            db, current_user.id, space.id, pid, req.model_dump(exclude_unset=True)
        )
    except ValueError as exc:
        raise HTTPException(status_code=409, detail=str(exc))
    if not updated:
        raise HTTPException(status_code=404, detail="Progress item not found in this space")
    await db.commit()
    await db.refresh(updated)
    return serialize_progress_item(updated)


@router.delete("/{space_id}/progress/{progress_id}")
async def delete_space_progress_endpoint(
    space_id: str,
    progress_id: str,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    space = await _get_owned_space(space_id, current_user.id, db)
    try:
        pid = uuid.UUID(str(progress_id))
    except ValueError:
        raise HTTPException(status_code=400, detail="Invalid progress ID")
    deleted = await delete_progress_item(db, current_user.id, space.id, pid)
    if not deleted:
        raise HTTPException(status_code=404, detail="Progress item not found in this space")
    await db.commit()
    return {"status": "deleted", "id": progress_id}


@router.delete("/{space_id}/progress")
async def clear_space_progress_endpoint(
    space_id: str,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    space = await _get_owned_space(space_id, current_user.id, db)
    deleted = await clear_space_progress(db, current_user.id, space.id)
    await db.commit()
    return {"status": "cleared", "deleted": deleted}
