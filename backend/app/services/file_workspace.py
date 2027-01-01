"""Chat workspace snapshots use the existing private attachment lifecycle."""
import asyncio
import mimetypes
from uuid import UUID

from sqlalchemy import select
from app.db.chat_history import active_session, accessible_file

from app.db.database import AsyncSessionLocal
from app.db.models import Document, Session, Message, StoredFile
from app.services.attachment_storage import (
    attachments_from, save_attachment, public_attachments, delete_stored_attachments, read_attachment,
    preview_content_type,
)
from app.services.ocr import render_pdf_page_to_png
from app.services.storage_quota import add_stored_file, assert_storage_quota


def session_filter(ctx):
    return (Session.id == UUID(str(ctx.session_id)), active_session(UUID(str(ctx.user_id))))


async def catalog(ctx):
    async with AsyncSessionLocal() as db:
        session = await db.scalar(select(Session).where(*session_filter(ctx)))
        if not session:
            raise ValueError("Session unavailable")
        records = {}
        metas = await db.scalars(select(Message.meta).where(
            Message.session_id == session.id, Message.is_active.is_(True), Message.role == "user"
        ).order_by(Message.created_at.desc()))
        for meta in metas:
            for item in reversed(attachments_from(meta)):
                if item.get("id") and item.get("storage_key"):
                    records[str(item["id"])] = item
        linked = {k: item["storage_key"] for k, item in records.items() if item.get("linked_file")}
        if linked:
            available = set(await db.scalars(select(StoredFile.storage_key).where(
                accessible_file(session.user_id), StoredFile.storage_key.in_(linked.values()))))
            for key, storage_key in linked.items():
                if storage_key not in available:
                    del records[key]
        if session.space_id and str(session.space_id) == str(ctx.space_id):
            docs = await db.scalars(select(Document).where(
                Document.user_id == session.user_id, Document.space_id == session.space_id,
                Document.session_id.is_(None), Document.storage_key.isnot(None)))
            for doc in docs:
                records[str(doc.id)] = dict(filename=doc.filename, storage_key=doc.storage_key)
    return records


def manifest(records, offset=0):
    return {"files": [{"id": key, "name": item["filename"], "generated": bool(item.get("generated"))}
                      for key, item in list(records.items())[offset:offset+40]],
            "next_offset": offset+40 if len(records) > offset+40 else None}


async def stage(records, keys):
    result = []
    remaining = 160 * 1024 * 1024
    seen_ids: set[str] = set()
    for key in dict.fromkeys(keys):
        resolved_id = key if key in records else None
        if resolved_id is None:
            matches = [rec_id for rec_id, rec in records.items() if rec.get("filename") == key]
            if len(matches) == 1:
                resolved_id = matches[0]
            elif len(matches) > 1:
                raise ValueError(f"Multiple files named '{key}' exist in this chat. Call execute_python_code with empty code to list file IDs.")
            else:
                raise ValueError(f"File '{key}' is unavailable in this chat. Call execute_python_code with empty code to list available file IDs.")
        if resolved_id in seen_ids:
            continue
        seen_ids.add(resolved_id)
        item = records[resolved_id]
        data = await read_attachment(item)
        remaining -= len(data)
        if remaining < 0:
            raise ValueError("Input limit exceeded")
        result.append((resolved_id, item["filename"], data))
    return result


async def inspect_file(ctx, args):
    records = await catalog(ctx)
    if args["mode"] == "list":
        return manifest(records, args.get("chunk_offset", 0))
    key = args.get("file_id")
    if not key:
        raise ValueError("Pass file_id from read_space_source mode=list.")
    [(key, name, data)] = await stage(records, [key])
    page = args.get("page_start", 1)
    extension = name.rsplit(".", 1)[-1].lower()
    if extension in {"docx", "xlsx", "pptx"}:
        from app.services.office_preview import office_data
        data = await asyncio.to_thread(office_data, data, extension, render=True)
    if data.startswith(b"%PDF-"):
        data = await render_pdf_page_to_png(data, page)
    return {"document": name, "page": page, "_visual": visual(data)}


def visual(data):
    mime = preview_content_type(data) if data and len(data) <= 10 * 1024 * 1024 else None
    if not mime or not mime.startswith("image/"):
        raise ValueError("Expected a supported image or renderable PDF page up to 10 MiB")
    return {"bytes": data, "mime_type": mime, "size": len(data), "filename": "inspection"}


async def publish(ctx, outputs):
    saved = []
    uid = UUID(str(ctx.user_id))
    total_bytes = sum(len(data) for data in outputs.values())
    try:
        async with AsyncSessionLocal.begin() as db:
            msg = await db.scalar(select(Message).join(Session).where(
                *session_filter(ctx), Message.id == UUID(str(ctx.prompt_id)),
                Message.role == "user", Message.is_active.is_(True)).with_for_update())
            if not msg:
                raise ValueError("Workspace unavailable")
            entries = attachments_from(msg.meta)
            if len(entries) + len(outputs) > 32:
                raise ValueError("Output count exceeded for this message")
            await assert_storage_quota(db, uid, add_bytes=total_bytes, add_files=len(outputs))
            for name, data in outputs.items():
                guessed = mimetypes.guess_type(name)[0] or "application/octet-stream"
                entry = await save_attachment(
                    name, data, user_id=uid, mime_type=guessed, is_image=bool(preview_content_type(data)),
                )
                add_stored_file(
                    db,
                    file_id=UUID(entry["id"]),
                    user_id=uid,
                    storage_key=entry["storage_key"],
                    filename=entry["filename"],
                    mime_type=entry["mime_type"],
                    size_bytes=entry["size"],
                    sha256=entry.get("sha256"),
                    origin="generated_output",
                    session_id=msg.session_id,
                    message_id=msg.id,
                )
                saved.append(dict(entry, generated=True))
            msg.meta = {**(msg.meta or {}), "attachments": entries + saved}
            public = public_attachments({"attachments": saved}, msg.session_id, msg.id)
    except BaseException:
        await delete_stored_attachments([item["storage_key"] for item in saved])
        raise
    return public
