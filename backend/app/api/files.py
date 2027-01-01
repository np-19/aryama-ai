"""Unified per-user file listing, storage summary, download, delete, and save-to-space API."""

import asyncio
import uuid
from pathlib import Path
from typing import Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import FileResponse, JSONResponse
from pydantic import BaseModel, Field
from sqlalchemy import asc, desc, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm.attributes import flag_modified

from app.api.auth import get_current_user
from app.api.space_access import _get_owned_space
from app.core.jobs import enqueue_file_index
from app.db.chat_history import accessible_file
from app.db.database import get_db
from app.db.models import Document, Message, Session as DbSession, Space, SpaceSource, StoredFile, User
from app.services.attachment_cleanup import clean_queued_attachments, queue_attachment_cleanup
from app.services.attachment_storage import (
    attachments_from, copy_stored_object, delete_stored_attachments, download_url, local_attachment_path,
    split_storage_key,
)
from app.services.document_ingest import SUPPORTED_DOC_EXTENSIONS
from app.services.file_index import register_space_file
from app.services.storage_quota import assert_storage_quota, get_user_storage_summary

router = APIRouter(prefix="/files", tags=["files"])


class BulkDeleteFilesRequest(BaseModel):
    ids: list[uuid.UUID] = Field(min_length=1, max_length=100)


class SaveToSpaceRequest(BaseModel):
    space_id: uuid.UUID


def _can_save_to_space(sf: StoredFile) -> bool:
    if sf.origin == "space_file":
        return False
    ext = sf.filename.rsplit(".", 1)[-1].lower() if "." in sf.filename else ""
    return ext in SUPPORTED_DOC_EXTENSIONS


def _serialize_file(sf: StoredFile, space_name: Optional[str], session_title: Optional[str]) -> dict:
    return {
        "id": str(sf.id),
        "filename": sf.filename,
        "mime_type": sf.mime_type,
        "size_bytes": int(sf.size_bytes),
        "origin": sf.origin,
        "is_image": sf.mime_type.startswith("image/"),
        "space_id": str(sf.space_id) if sf.space_id else None,
        "space_name": space_name,
        "session_id": str(sf.session_id) if sf.session_id else None,
        "session_title": session_title,
        "document_id": str(sf.document_id) if sf.document_id else None,
        "message_id": str(sf.message_id) if sf.message_id else None,
        "created_at": sf.created_at.isoformat(),
        "download_path": f"/api/files/{sf.id}/download",
        "can_save_to_space": _can_save_to_space(sf),
    }


def _scrub_message_meta(meta: dict | None, removed_keys: set[str]) -> tuple[dict | None, bool]:
    if not isinstance(meta, dict):
        return meta, False
    changed = False
    next_meta = dict(meta)

    def scrub_entry(entry: dict) -> dict:
        nonlocal changed
        if entry.get("storage_key") in removed_keys:
            changed = True
            updated = {k: v for k, v in entry.items() if k != "storage_key"}
            updated["deleted"] = True
            return updated
        return entry

    if isinstance(next_meta.get("attachments"), list):
        next_meta["attachments"] = [
            scrub_entry(item) if isinstance(item, dict) else item for item in next_meta["attachments"]
        ]
    if isinstance(next_meta.get("attachment"), dict):
        next_meta["attachment"] = scrub_entry(next_meta["attachment"])
    return next_meta, changed


async def _delete_stored_files(
    db: AsyncSession,
    user_id: uuid.UUID,
    file_ids: list[uuid.UUID],
) -> tuple[list[str], int, set[str]]:
    unique_ids = list(dict.fromkeys(file_ids))
    files = list((await db.scalars(
        select(StoredFile)
        .where(StoredFile.user_id == user_id, StoredFile.id.in_(unique_ids))
        .with_for_update()
    )).all())
    if not files:
        return [], 0, set()

    deleted_ids = [str(sf.id) for sf in files]
    freed_bytes = sum(int(sf.size_bytes) for sf in files)
    storage_keys = {sf.storage_key for sf in files if sf.storage_key}

    doc_ids = [sf.document_id for sf in files if sf.document_id]
    cascaded_doc_ids: set[uuid.UUID] = set()
    space_doc_source_ids: list[uuid.UUID] = []
    if doc_ids:
        docs = list((await db.scalars(
            select(Document).where(Document.user_id == user_id, Document.id.in_(doc_ids))
        )).all())
        cascaded_doc_ids = {doc.id for doc in docs}
        for doc in docs:
            if doc.source_id and doc.source_kind == "file":
                space_doc_source_ids.append(doc.source_id)
            await db.delete(doc)
        await db.flush()

    if space_doc_source_ids:
        for source_id in set(space_doc_source_ids):
            remaining = await db.scalar(select(func.count(Document.id)).where(Document.source_id == source_id))
            if not remaining:
                src = await db.scalar(
                    select(SpaceSource).where(SpaceSource.id == source_id, SpaceSource.kind == "file")
                )
                if src:
                    await db.delete(src)

    if storage_keys:
        msgs = (await db.scalars(
            select(Message)
            .join(DbSession, DbSession.id == Message.session_id)
            .where(
                DbSession.user_id == user_id,
                or_(Message.meta.has_key("attachments"), Message.meta.has_key("attachment")),
            )
        )).all()
        for msg in msgs:
            if not any(item.get("storage_key") in storage_keys for item in attachments_from(msg.meta)):
                continue
            updated_meta, changed = _scrub_message_meta(msg.meta, storage_keys)
            if changed:
                msg.meta = updated_meta
                flag_modified(msg, "meta")

    for sf in files:
        if sf.document_id and sf.document_id in cascaded_doc_ids:
            db.expunge(sf)
        else:
            await db.delete(sf)

    queued = await queue_attachment_cleanup(db, storage_keys)
    return deleted_ids, freed_bytes, queued


@router.get("/summary")
async def get_files_summary(
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    return await get_user_storage_summary(db, current_user.id)


@router.get("")
async def list_files(
    q: str = Query(default="", max_length=200),
    origin: Literal["all", "space_file", "chat_document", "chat_image", "generated_output"] = "all",
    space_id: Optional[uuid.UUID] = Query(default=None),
    sort: Literal["newest", "oldest", "largest", "smallest", "name"] = "newest",
    limit: int = Query(default=50, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    filters = [accessible_file(current_user.id)]
    if origin != "all":
        filters.append(StoredFile.origin == origin)
    if space_id is not None:
        filters.append(StoredFile.space_id == space_id)
    cleaned_q = q.strip()
    if cleaned_q:
        filters.append(StoredFile.filename.ilike(f"%{cleaned_q}%"))

    order_map = {
        "newest": (desc(StoredFile.created_at), desc(StoredFile.id)),
        "oldest": (asc(StoredFile.created_at), asc(StoredFile.id)),
        "largest": (desc(StoredFile.size_bytes), desc(StoredFile.created_at), desc(StoredFile.id)),
        "smallest": (asc(StoredFile.size_bytes), desc(StoredFile.created_at), desc(StoredFile.id)),
        "name": (asc(func.lower(StoredFile.filename)), desc(StoredFile.created_at), desc(StoredFile.id)),
    }

    total = int(await db.scalar(select(func.count(StoredFile.id)).where(*filters)) or 0)
    rows = (await db.execute(
        select(StoredFile, Space.name, DbSession.title)
        .outerjoin(Space, Space.id == StoredFile.space_id)
        .outerjoin(DbSession, DbSession.id == StoredFile.session_id)
        .where(*filters)
        .order_by(*order_map[sort])
        .offset(offset)
        .limit(limit)
    )).all()

    items = [_serialize_file(sf, space_name, session_title) for sf, space_name, session_title in rows]
    summary = await get_user_storage_summary(db, current_user.id)
    return {
        "items": items,
        "total": total,
        "has_more": offset + len(items) < total,
        "summary": summary,
    }


@router.get("/{file_id}/download")
async def download_user_file(
    file_id: uuid.UUID,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    row = (await db.execute(
        select(StoredFile, DbSession.temporary_until)
        .outerjoin(DbSession, DbSession.id == StoredFile.session_id)
        .where(StoredFile.id == file_id, accessible_file(current_user.id))
    )).one_or_none()
    if not row:
        raise HTTPException(status_code=404, detail="File not found")
    sf, expires_at = row

    try:
        backend, key = split_storage_key(sf.storage_key)
        if backend == "s3":
            return JSONResponse({"url": await download_url(key, expires_at)}, headers={"Cache-Control": "private, no-store"})
        path = local_attachment_path(key)
        if not await asyncio.to_thread(path.is_file):
            raise FileNotFoundError
    except FileNotFoundError:
        raise HTTPException(status_code=404, detail="File not found") from None

    is_img = sf.mime_type.startswith("image/")
    return FileResponse(
        path,
        media_type=sf.mime_type or "application/octet-stream",
        filename=None if is_img else sf.filename,
        headers={"Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff"},
    )


@router.delete("/{file_id}")
async def delete_user_file(
    file_id: uuid.UUID,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    deleted_ids, freed_bytes, queued = await _delete_stored_files(db, current_user.id, [file_id])
    if not deleted_ids:
        raise HTTPException(status_code=404, detail="File not found")
    await db.commit()
    await clean_queued_attachments(queued)
    return {"status": "deleted", "id": str(file_id), "freed_bytes": freed_bytes}


@router.post("/bulk-delete")
async def bulk_delete_user_files(
    body: BulkDeleteFilesRequest,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    deleted_ids, freed_bytes, queued = await _delete_stored_files(db, current_user.id, body.ids)
    await db.commit()
    await clean_queued_attachments(queued)
    return {"deleted_ids": deleted_ids, "freed_bytes": freed_bytes}


@router.post("/{file_id}/save-to-space", status_code=202)
async def save_file_to_space(
    file_id: uuid.UUID,
    body: SaveToSpaceRequest,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    sf = await db.scalar(
        select(StoredFile).where(StoredFile.id == file_id, accessible_file(current_user.id))
    )
    if not sf:
        raise HTTPException(status_code=404, detail="File not found")
    space = await _get_owned_space(str(body.space_id), current_user.id, db)

    filename = Path(sf.filename).name or "document"
    ext = filename.rsplit(".", 1)[-1].lower() if "." in filename else ""
    if ext not in SUPPORTED_DOC_EXTENSIONS:
        raise HTTPException(
            status_code=400,
            detail=f"Unsupported file type '{filename}' (.{ext}).",
        )

    if sf.sha256:
        existing = await db.scalar(
            select(Document.filename).where(
                Document.space_id == space.id,
                Document.user_id == current_user.id,
                Document.content_hash == sf.sha256,
            ).limit(1)
        )
        if existing:
            raise HTTPException(
                status_code=409,
                detail=f"'{existing}' with the same content is already in this Space.",
            )

    await assert_storage_quota(db, current_user.id, add_bytes=sf.size_bytes, add_files=1)

    new_doc_id = uuid.uuid4()
    new_key = await copy_stored_object(
        sf.storage_key,
        dest_user_id=current_user.id,
        namespace="documents",
        dest_file_id=new_doc_id,
        filename=filename,
        mime_type=sf.mime_type,
    )
    try:
        result = await register_space_file(
            db, current_user.id, space.id, filename, ext, new_key,
            digest=sf.sha256, document_id=new_doc_id, size_bytes=sf.size_bytes,
        )
        await db.commit()
    except Exception:
        await db.rollback()
        await delete_stored_attachments([new_key])
        raise

    await enqueue_file_index(result["source_id"], str(current_user.id))
    return result
