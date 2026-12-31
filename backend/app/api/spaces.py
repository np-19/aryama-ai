import uuid
from typing import Literal, Optional
from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select, desc, func

from app.db.database import get_db
from app.db.chat_history import visible_chat_session
from app.db.models import Space, Session as DbSession, Document, DocumentChunk, User, SpaceSource, StoredFile
from app.api.auth import get_current_user
from app.services.attachment_cleanup import clean_queued_attachments, queue_attachment_cleanup
from app.services.attachment_storage import attachments_from, delete_stored_attachments
from app.services.provider_connections import available_models
from app.services.space_progress import (
    clear_space_progress,
    delete_progress_item,
    exclusive_sessions_for_progress,
    list_space_progress,
    serialize_progress_item,
    update_progress_item,
    upsert_space_progress,
)

from app.api.space_access import _get_owned_space, _serialize_source
from app.api import space_files, space_sources
from app.api.space_sources import create_space_source


router = APIRouter(prefix="/spaces", tags=["spaces"])
MAX_SPACE_INSTRUCTION_LENGTH = 30_000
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
        select(Document, func.count(DocumentChunk.id), func.max(StoredFile.size_bytes))
        .outerjoin(DocumentChunk, DocumentChunk.document_id == Document.id)
        .outerjoin(StoredFile, StoredFile.document_id == Document.id)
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
    doc_id_by_source_id = {str(doc.source_id): str(doc.id) for doc, _, _ in docs if doc.source_id}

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
    for doc, chunk_count, size_bytes in docs:
        meta = doc.meta or {}
        item = {
            "id": str(doc.id),
            "source_id": str(doc.source_id) if doc.source_id else None,
            "filename": doc.filename,
            "file_type": doc.file_type,
            "total_pages": doc.total_pages,
            "chunks_count": chunk_count,
            "size_bytes": int(size_bytes) if size_bytes is not None else None,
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
    storage_keys = list(await db.scalars(select(StoredFile.storage_key).where(
        (StoredFile.space_id == space.id) | StoredFile.session_id.in_(sessions)
    )))
    storage_keys.extend(await db.scalars(select(Document.storage_key).where(
        ((Document.space_id == space.id) | Document.session_id.in_(sessions)) & Document.storage_key.isnot(None)
    )))
    await db.delete(space)
    queued = await queue_attachment_cleanup(db, storage_keys)
    await db.commit()
    await clean_queued_attachments(queued)
    return {"status": "deleted", "space_id": space_id}


router.include_router(space_files.router)
router.include_router(space_sources.router)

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
