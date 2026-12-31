import re
import uuid
from pathlib import Path
from typing import Any, List, Optional
from fastapi import APIRouter, Depends, HTTPException, UploadFile, File
from fastapi.responses import JSONResponse
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select, func

from app.core.jobs import enqueue_file_index
from app.db.database import get_db
from app.db.models import Document, User, SpaceSource
from app.api.auth import get_current_user
from app.services.attachment_cleanup import clean_queued_attachments, queue_attachment_cleanup
from app.services.attachment_storage import delete_stored_attachments
from app.services.document_ingest import SUPPORTED_DOC_EXTENSIONS
from app.services.file_index import stage_space_file

from app.api.space_access import _get_owned_space


router = APIRouter()
MAX_UPLOAD_FILE_BYTES = 150 * 1024 * 1024
UPLOAD_SIZE_ERROR = "Files in one upload can total up to 150 MiB. Upload large files separately."
UPLOAD_ID = re.compile(r"[a-zA-Z0-9_-]{16,80}")
upload_progress: dict[tuple[uuid.UUID, uuid.UUID, str], dict[str, Any]] = {}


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
