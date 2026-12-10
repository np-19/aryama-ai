import uuid
from pathlib import Path
from typing import List, Optional
from fastapi import APIRouter, Depends, HTTPException, UploadFile, File
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select, desc, func

from app.db.database import get_db
from app.db.models import Space, Session as DbSession, Document, DocumentChunk, Message, User
from app.api.auth import get_current_user
from app.services.attachment_storage import attachments_from, delete_stored_attachments
from app.services.document_ingest import SUPPORTED_DOC_EXTENSIONS, ingest_scoped_document

router = APIRouter(prefix="/spaces", tags=["spaces"])


class SpaceCreateRequest(BaseModel):
    name: str = Field(..., min_length=1, max_length=120)
    description: str = Field(default="", max_length=1000)
    system_instruction: str = Field(default="", max_length=6000)
    always_search_kb: bool = True
    strict_kb_only: bool = False


class SpaceUpdateRequest(BaseModel):
    name: Optional[str] = Field(default=None, min_length=1, max_length=120)
    description: Optional[str] = Field(default=None, max_length=1000)
    system_instruction: Optional[str] = Field(default=None, max_length=6000)
    always_search_kb: Optional[bool] = None
    strict_kb_only: Optional[bool] = None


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


@router.get("")
async def list_spaces(
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    stmt = (
        select(Space)
        .where(Space.user_id == current_user.id)
        .order_by(desc(Space.updated_at))
    )
    spaces = (await db.execute(stmt)).scalars().all()

    results = []
    for sp in spaces:
        sessions_stmt = (
            select(DbSession)
            .where((DbSession.space_id == sp.id) & (DbSession.user_id == current_user.id))
            .order_by(desc(DbSession.updated_at))
        )
        space_sessions = (await db.execute(sessions_stmt)).scalars().all()
        results.append({
            "id": str(sp.id),
            "name": sp.name,
            "description": sp.description,
            "system_instruction": sp.system_instruction,
            "always_search_kb": bool(sp.always_search_kb),
            "strict_kb_only": bool(sp.strict_kb_only),
            "sessions": [
                {
                    "id": str(s.id),
                    "title": s.title,
                    "space_id": str(sp.id),
                    "created_at": s.created_at.isoformat(),
                    "updated_at": s.updated_at.isoformat(),
                }
                for s in space_sessions
            ],
            "created_at": sp.created_at.isoformat(),
            "updated_at": sp.updated_at.isoformat(),
        })
    return results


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
        "description": space.description,
        "system_instruction": space.system_instruction,
        "always_search_kb": bool(space.always_search_kb),
        "strict_kb_only": bool(space.strict_kb_only),
        "sessions": [],
        "created_at": space.created_at.isoformat(),
        "updated_at": space.updated_at.isoformat(),
    }


@router.get("/{space_id}")
async def get_space_detail(
    space_id: str,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    space = await _get_owned_space(space_id, current_user.id, db)

    files_res = await db.execute(
        select(Document)
        .where((Document.space_id == space.id) & (Document.user_id == current_user.id))
        .order_by(desc(Document.created_at))
    )
    docs = files_res.scalars().all()

    sessions_res = await db.execute(
        select(DbSession)
        .where((DbSession.space_id == space.id) & (DbSession.user_id == current_user.id))
        .order_by(desc(DbSession.updated_at))
    )
    sessions = sessions_res.scalars().all()

    doc_items = []
    for doc in docs:
        chunk_count = await db.scalar(
            select(func.count(DocumentChunk.id)).where(DocumentChunk.document_id == doc.id)
        )
        doc_items.append({
            "id": str(doc.id),
            "filename": doc.filename,
            "file_type": doc.file_type,
            "total_pages": doc.total_pages,
            "chunks_count": int(chunk_count or 0),
            "created_at": doc.created_at.isoformat(),
        })

    return {
        "space": {
            "id": str(space.id),
            "name": space.name,
            "description": space.description,
            "system_instruction": space.system_instruction,
            "always_search_kb": bool(space.always_search_kb),
            "strict_kb_only": bool(space.strict_kb_only),
            "created_at": space.created_at.isoformat(),
            "updated_at": space.updated_at.isoformat(),
        },
        "files": doc_items,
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
    space = await _get_owned_space(space_id, current_user.id, db)
    sessions = select(DbSession.id).where(DbSession.space_id == space.id)
    storage_keys = list(await db.scalars(select(Document.storage_key).where(
        (Document.space_id == space.id) | Document.session_id.in_(sessions)
    )))
    message_metas = await db.scalars(select(Message.meta).where(Message.session_id.in_(sessions)))
    storage_keys.extend(item.get("storage_key") for meta in message_metas for item in attachments_from(meta))
    await db.delete(space)
    await db.commit()
    await delete_stored_attachments(storage_keys)
    return {"status": "deleted", "space_id": space_id}


@router.post("/{space_id}/files")
async def upload_space_file(
    space_id: str,
    file: Optional[UploadFile] = File(None),
    files: Optional[List[UploadFile]] = File(None),
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    space = await _get_owned_space(space_id, current_user.id, db)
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
    for item in uploads:
        filename = Path(item.filename or "document").name
        ext = filename.split(".")[-1].lower() if "." in filename else ""
        if ext not in SUPPORTED_DOC_EXTENSIONS:
            raise HTTPException(
                status_code=400,
                detail=f"Unsupported file type '{filename}' (.{ext}). Supported: {', '.join(sorted(SUPPORTED_DOC_EXTENSIONS))}",
            )

        validated_uploads.append((filename, item))

    uploaded_items = []
    storage_keys = []
    try:
        for filename, item in validated_uploads:
            doc_record = await ingest_scoped_document(
                db=db, user_id=current_user.id, filename=filename,
                file_bytes=await item.read(), space_id=space.id,
            )
            storage_keys.append(doc_record.storage_key)
            await db.flush()
            chunk_count = await db.scalar(
                select(func.count(DocumentChunk.id)).where(DocumentChunk.document_id == doc_record.id)
            )
            uploaded_items.append({
                "id": str(doc_record.id),
                "filename": doc_record.filename,
                "file_type": doc_record.file_type,
                "total_pages": doc_record.total_pages,
                "chunks_count": int(chunk_count or 0),
                "space_id": str(space.id),
                "status": "READY",
            })
        await db.commit()
    except Exception:
        await delete_stored_attachments(storage_keys)
        raise
    if len(uploaded_items) == 1:
        return {**uploaded_items[0], "uploaded": uploaded_items, "count": 1}
    return {"uploaded": uploaded_items, "count": len(uploaded_items), "filename": f"{len(uploaded_items)} files"}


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
    await db.delete(doc)
    await db.commit()
    await delete_stored_attachments([storage_key])
    return {"status": "deleted", "document_id": document_id}
