import asyncio
import re
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, List, Optional
from fastapi import APIRouter, Depends, HTTPException, UploadFile, File
from fastapi.responses import FileResponse, JSONResponse
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select, func
from pydantic import BaseModel, Field

from app.core.config import settings
from app.core.jobs import enqueue_file_index
from app.db.database import get_db
from app.db.models import Document, User, SpaceFileUpload, SpaceSource
from app.api.auth import get_current_user
from app.services.attachment_cleanup import clean_queued_attachments, queue_attachment_cleanup
from app.services.attachment_storage import (
    AttachmentStorageError, delete_stored_attachments, download_url, local_attachment_path,
    presign_space_upload, space_upload_key, space_upload_size, split_storage_key,
)
from app.services.document_ingest import SUPPORTED_DOC_EXTENSIONS
from app.services.file_index import register_space_file, stage_space_file
from app.services.file_validation import validate_file_magic
from app.services.storage_quota import assert_storage_quota

from app.api.space_access import _get_owned_space


router = APIRouter()
MAX_UPLOAD_FILE_BYTES = 100 * 1024 * 1024
UPLOAD_SIZE_ERROR = "Files in one upload can total up to 100 MiB. Upload large files separately."
UPLOAD_ID = re.compile(r"[a-zA-Z0-9_-]{16,80}")
upload_progress: dict[tuple[uuid.UUID, uuid.UUID, str], dict[str, Any]] = {}


STORAGE_UNAVAILABLE = "File storage is temporarily unavailable. Try again when storage is reachable."


class SpaceUploadRequest(BaseModel):
    filename: str = Field(min_length=1, max_length=255)
    size: int = Field(gt=0, strict=True)
    sha256: Optional[str] = Field(default=None, pattern=r"^[a-f0-9]{64}$")
    allow_duplicate: bool = False


def document_extension(filename: str) -> str:
    ext = filename.rsplit(".", 1)[-1].lower() if "." in filename else ""
    if ext not in SUPPORTED_DOC_EXTENSIONS:
        raise HTTPException(
            status_code=400,
            detail=f"Unsupported file type '{filename}' (.{ext}). Supported: {', '.join(sorted(SUPPORTED_DOC_EXTENSIONS))}",
        )
    return ext


@router.post("/{space_id}/files/uploads")
async def prepare_space_upload(
    space_id: str,
    body: SpaceUploadRequest,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    space = await _get_owned_space(space_id, current_user.id, db)
    filename = Path(body.filename).name
    document_extension(filename)
    if body.size > MAX_UPLOAD_FILE_BYTES:
        raise HTTPException(status_code=413, detail=UPLOAD_SIZE_ERROR)
    if body.sha256 and not body.allow_duplicate:
        existing = await db.scalar(
            select(Document.filename).where(
                Document.space_id == space.id,
                Document.user_id == current_user.id,
                Document.content_hash == body.sha256,
            ).limit(1)
        )
        if existing:
            raise HTTPException(
                status_code=409,
                detail=f"'{existing}' with the same content is already in this Space.",
            )
    if settings.STORAGE_DRIVER != "s3":
        return {"mode": "multipart"}

    await assert_storage_quota(db, current_user.id, add_bytes=body.size, add_files=1)
    upload_id = uuid.uuid4()
    try:
        url, headers = await presign_space_upload(current_user.id, upload_id, filename, body.size)
    except AttachmentStorageError as exc:
        raise HTTPException(status_code=503, detail=STORAGE_UNAVAILABLE) from exc
    db.add(SpaceFileUpload(
        id=upload_id, user_id=current_user.id, space_id=space.id, filename=filename,
        size=body.size, sha256=body.sha256, expires_at=datetime.now(timezone.utc) + timedelta(hours=1),
    ))
    await db.commit()
    return JSONResponse(
        {"mode": "direct", "id": str(upload_id), "url": url, "headers": headers},
        headers={"Cache-Control": "no-store"},
    )


@router.post("/{space_id}/files/uploads/{upload_id}/complete", status_code=202)
async def complete_space_upload(
    space_id: str,
    upload_id: uuid.UUID,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    space = await _get_owned_space(space_id, current_user.id, db)
    upload = await db.scalar(select(SpaceFileUpload).where(
        SpaceFileUpload.id == upload_id,
        SpaceFileUpload.space_id == space.id,
        SpaceFileUpload.user_id == current_user.id,
    ).with_for_update())
    if upload is None:
        raise HTTPException(status_code=404, detail="Upload not found. Start a new upload.")
    if upload.expires_at <= datetime.now(timezone.utc):
        raise HTTPException(status_code=410, detail="Upload expired. Start a new upload.")

    doc = await db.get(Document, upload_id)
    if doc is None:
        if upload.completed:
            raise HTTPException(status_code=410, detail="This uploaded file has been removed.")
        try:
            size = await space_upload_size(current_user.id, upload_id)
        except FileNotFoundError as exc:
            raise HTTPException(status_code=409, detail="The file did not reach storage. Try uploading again.") from exc
        except AttachmentStorageError as exc:
            raise HTTPException(status_code=503, detail=STORAGE_UNAVAILABLE) from exc
        if size != upload.size:
            raise HTTPException(status_code=400, detail="Stored file size does not match the upload.")
        result = await register_space_file(
            db, current_user.id, space.id, upload.filename, document_extension(upload.filename),
            f"s3:{space_upload_key(current_user.id, upload_id)}",
            digest=upload.sha256, document_id=upload_id, size_bytes=size,
        )
        upload.completed = True
    else:
        result = {"id": str(doc.id), "source_id": str(doc.source_id)}
    user_id = str(current_user.id)
    await db.commit()
    # The file worker also dispatches persisted queued sources after a queue outage.
    await enqueue_file_index(result["source_id"], user_id)
    return {"id": result["id"], "source_id": result["source_id"]}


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
            size = 0
            while chunk := await item.read(1024 * 1024):
                size += len(chunk)
                if total_size + size > MAX_UPLOAD_FILE_BYTES:
                    raise HTTPException(status_code=413, detail=UPLOAD_SIZE_ERROR)
            await item.seek(0)
        if not size:
            raise HTTPException(status_code=400, detail=f"File '{filename}' is empty.")
        total_size += size
        if total_size > MAX_UPLOAD_FILE_BYTES:
            raise HTTPException(status_code=413, detail=UPLOAD_SIZE_ERROR)
        ext = document_extension(filename)
        validated_uploads.append((filename, ext, item))

    for filename, ext, item in validated_uploads:
        head = await item.read(8192)
        await item.seek(0)
        try:
            validate_file_magic(head, ext, filename)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from None

    await assert_storage_quota(db, current_user.id, add_bytes=total_size, add_files=len(validated_uploads))

    uploaded_items = []
    storage_keys = []
    key = (current_user.id, space.id, upload_id) if upload_id else None
    if key is not None and key in upload_progress:
        raise HTTPException(status_code=409, detail="This upload is already processing.")

    try:
        if key is not None:
            upload_progress[key] = {"stage": "storing"}
        for filename, ext, item in validated_uploads:
            uploaded_items.append(await stage_space_file(
                db, current_user.id, space.id, filename, ext, item.file, storage_keys,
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


@router.get("/{space_id}/files/{document_id}/download")
async def download_space_file(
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

    doc = await db.scalar(
        select(Document).where(
            Document.id == did, Document.space_id == space.id, Document.user_id == current_user.id,
        )
    )
    if not doc or not doc.storage_key:
        raise HTTPException(status_code=404, detail="File not found in this space")

    try:
        backend, key = split_storage_key(doc.storage_key)
        if backend == "s3":
            return JSONResponse({"url": await download_url(key)}, headers={"Cache-Control": "private, no-store"})
        path = local_attachment_path(key)
        if not await asyncio.to_thread(path.is_file):
            raise FileNotFoundError
    except FileNotFoundError:
        raise HTTPException(status_code=404, detail="File not found") from None

    return FileResponse(
        path,
        media_type="application/octet-stream",
        filename=doc.filename,
        headers={"Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff"},
    )
