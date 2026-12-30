import asyncio
from collections.abc import Callable
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
import logging
import uuid
from datetime import datetime, timedelta, timezone as dt_timezone
from pathlib import Path
from typing import List

import anyio
from fastapi import HTTPException, UploadFile
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import desc, func, select

from app.db.database import AsyncSessionLocal
from app.db.models import Session as DbSession, Message, User, Space, UserPreference, ChatTurnLease
from app.services.document_ingest import chunk_code_or_markdown, ingest_scoped_document, ingest_source_document, parse_document_bytes
from app.services.ocr import create_gemini_ocr, read_ocr_config
from app.services.chat_turns import discard_account_prompt, save_account_prompt
from app.services.session_titles import fallback_session_title
from app.services.user_preferences import write_preferences
from app.providers.models import normalize_thinking
from app.services.attachment_cleanup import queue_attachment_cleanup
from app.services.attachment_storage import attachments_from, delete_stored_attachments, load_attached_images, save_attachment
from app.db.mongo import get_guest_session, create_or_update_guest_session, append_guest_message, discard_trailing_guest_user_message, guest_lease_active, lease_existing_guest_turn, release_guest_turn, truncate_guest_session_messages
from app.db.branches import link_chain
from app.db.session_claims import guest_session_unavailable, lock_guest_session, session_uuid
from app.services.provider_connections import available_models, resolve_model

from app.providers.base import BaseLLMProvider
from app.providers.catalog import ModelSpec


def extract_document_text(filename: str, file_bytes: bytes) -> str:
    ext = filename.split(".")[-1].lower() if "." in filename else ""
    try:
        if ext == "pdf":
            import io
            from pypdf import PdfReader
            reader = PdfReader(io.BytesIO(file_bytes))
            pages_text = []
            for idx, page in enumerate(reader.pages[:25]):
                t = page.extract_text()
                if t:
                    pages_text.append(f"--- Page {idx+1} ---\n{t.strip()}")
            return "\n\n".join(pages_text) or "[Empty PDF]"
        elif ext == "docx":
            import io
            from docx import Document as DocxReader
            doc = DocxReader(io.BytesIO(file_bytes))
            return "\n".join([p.text for p in doc.paragraphs if p.text.strip()]) or "[Empty DOCX]"
        elif ext in ["csv", "tsv"]:
            import io
            import pandas as pd
            df = pd.read_csv(io.BytesIO(file_bytes), sep="\t" if ext == "tsv" else ",")
            return f"Dataset with {len(df)} rows:\n{df.head(25).to_string()}\n\nSummary stats:\n{df.describe(include='all').to_string()}"
        elif ext == "zip":
            import io, zipfile
            with zipfile.ZipFile(io.BytesIO(file_bytes)) as z:
                infos = z.infolist()
                file_list = [i.filename for i in infos]
                contents = [f"ZIP Archive contains {len(file_list)} files:\n" + "\n".join(file_list[:40])]
                for info in infos[:8]:
                    fname = info.filename
                    if not fname.endswith("/") and info.file_size <= 2 * 1024 * 1024:
                        fext = fname.split(".")[-1].lower() if "." in fname else ""
                        if fext in ["txt", "md", "py", "ts", "js", "json", "html", "css", "yml", "yaml", "sh"]:
                            try:
                                raw = z.read(info).decode("utf-8", errors="ignore")
                                contents.append(f"\n--- File: {fname} ---\n{raw[:3000]}")
                            except Exception:
                                pass
                return "\n".join(contents)
        else:
            return file_bytes.decode("utf-8", errors="ignore")
    except Exception as e:
        return f"[Error parsing document: {str(e)}]"


logger = logging.getLogger(__name__)


@asynccontextmanager
async def _pending_uploads():
    """Only newly stored files belong to this preparation attempt."""
    stored = []
    try:
        yield stored
    except BaseException:
        keys = {item["storage_key"] for item in stored if item.get("storage_key")}
        if keys:
            with anyio.CancelScope(shield=True):
                try:
                    remaining = keys - await delete_stored_attachments(keys)
                    if remaining:
                        async with AsyncSessionLocal.begin() as cleanup:
                            await queue_attachment_cleanup(cleanup, remaining)
                except Exception:
                    logger.exception("Failed to clean up uncommitted chat uploads")
        raise


async def _store_chat_uploads(db, user_id, session_id, images, documents, *, stored: list[dict]):
    for img in images:
        meta = await save_attachment(
            img["filename"], img["bytes"], mime_type=img["mime_type"],
            is_image=True, allow_r2=user_id is not None,
        )
        if img.get("ocr_used"):
            meta["ocr_used"] = True
        if img.get("ocr_warnings"):
            meta["ocr_warnings"] = img["ocr_warnings"]
        stored.append(meta)
    for doc_entry in documents:
        if len(doc_entry) == 3:
            filename, data, parsed_doc = doc_entry
        else:
            filename, data = doc_entry
            parsed_doc = None
        if user_id is None:
            meta = {"filename": filename, "size": len(data), "is_image": False}
            if parsed_doc:
                if parsed_doc.get("ocr_used"):
                    meta["ocr_used"] = True
                    meta["ocr_pages"] = parsed_doc.get("ocr_pages", [])
                if parsed_doc.get("ocr_warnings"):
                    meta["ocr_warnings"] = parsed_doc["ocr_warnings"]
            stored.append(meta)
        else:
            doc = await ingest_scoped_document(
                db, user_id, filename, data, session_id=session_id, parsed=parsed_doc
            )
            meta = {"id": str(doc.id), "filename": doc.filename, "size": len(data),
                    "is_image": False, "storage_key": doc.storage_key}
            if getattr(doc, "ocr_used", False):
                meta["ocr_used"] = True
                meta["ocr_pages"] = getattr(doc, "ocr_pages", [])
            if getattr(doc, "ocr_warnings", None):
                meta["ocr_warnings"] = doc.ocr_warnings
            stored.append(meta)
    return stored


def _reuse_edited_prompt(old_content, old_meta, new_prompt):
    display = (old_meta or {}).get("display_content")
    if isinstance(display, str) and old_content.endswith(f"\n\n{display}"):
        return old_content.removesuffix(f"\n\n{display}") + f"\n\n{new_prompt}"
    return new_prompt


async def _apply_non_vision_image_ocr(
    prompt: str,
    image_items: List[dict],
    ocr_fn,
) -> tuple[str, List[tuple[str, str]]]:
    if ocr_fn is None:
        raise HTTPException(400, "The selected model does not support image attachments.")
    ocr_blocks: List[str] = []
    ocr_image_texts: List[tuple[str, str]] = []
    for img in image_items:
        try:
            res = await ocr_fn(img["bytes"], img["mime_type"], filename=img["filename"], page_number=1)
            extracted = str(res.get("text") or "").strip()
            if extracted:
                img["ocr_used"] = True
                ocr_image_texts.append((img["filename"], extracted))
                ocr_blocks.append(f"[Attached image OCR: {img['filename']}]\n{extracted[:12000]}")
            if res.get("warnings"):
                img["ocr_warnings"] = list(res["warnings"])
        except Exception as exc:
            img["ocr_warnings"] = [f"OCR failed: {exc}"]
    if ocr_blocks:
        prompt = "\n\n".join(ocr_blocks) + f"\n\n{prompt}"
    return prompt, ocr_image_texts


@dataclass
class PreparedChat:
    prompt: str
    raw_display_prompt: str
    model: str | None
    thinking: str | None
    provider: BaseLLMProvider
    model_spec: ModelSpec | None
    supports_vision: bool
    image_items: list[dict]
    pending_docs: list[tuple]
    ocr_fn: Callable | None
    ocr_image_texts: list[tuple[str, str]]
    has_uploads: bool
    explicit_model: bool
    resolved_session_id: str | None = None
    resolved_space_id: str | None = None
    is_new_session: bool = False
    initial_title: str | None = None
    regenerate_message_id: str | None = None
    restore_prompt_id: str | None = None
    saved_user_msg_id: str | None = None
    remembered_preferences: dict = field(default_factory=dict)
    history: list[dict] = field(default_factory=list)
    lease_id: uuid.UUID = field(default_factory=uuid.uuid4)
    all_user_att_metas: list[dict] = field(default_factory=list)
    memory_excluded: bool = False


async def _restore_attachments(chat: PreparedChat, metadata: dict | None, *, edited_content: str | None = None):
    """Reuse the original upload and OCR context on edits and regenerations."""
    chat.all_user_att_metas = attachments_from(metadata)
    if edited_content is None and chat.image_items:
        return
    chat.image_items = await load_attached_images(metadata)
    if edited_content is not None:
        chat.prompt = _reuse_edited_prompt(edited_content, metadata, chat.prompt)
    if not chat.supports_vision and chat.image_items and "[Attached image OCR:" not in chat.prompt:
        chat.prompt, _ = await _apply_non_vision_image_ocr(chat.prompt, chat.image_items, chat.ocr_fn)


async def _read_uploads(current_user, prompt, raw_images, raw_files, skip_save_user_message):
    raw_display_prompt = prompt
    if len(raw_images) + len(raw_files) > 10:
        raise HTTPException(
            status_code=400,
            detail="You can attach at most 10 files per message."
        )

    # 1. Read attached images and documents
    image_items: List[dict] = []
    pending_docs: List[tuple] = []

    for img_file in raw_images:
        img_bytes = await img_file.read()
        img_mime = img_file.content_type or "image/png"
        img_name = Path(img_file.filename or "image.png").name
        if not current_user and len(img_bytes) > 3 * 1024 * 1024:
            raise HTTPException(
                status_code=400,
                detail="Guest image uploads are limited to 3MB. Please sign in to upload larger files."
            )
        if len(img_bytes) > 10 * 1024 * 1024:
            raise HTTPException(status_code=400, detail=f"Image '{img_name}' exceeds 10 MB limit.")
        image_items.append({"bytes": img_bytes, "mime_type": img_mime, "filename": img_name, "size": len(img_bytes)})

    ocr_cfg = read_ocr_config()
    ocr_fn = create_gemini_ocr(config=ocr_cfg)

    doc_blocks: List[str] = []
    for doc_file in raw_files:
        file_bytes = await doc_file.read()
        filename = Path(doc_file.filename or "uploaded_file").name
        f_ext = filename.split(".")[-1].lower() if "." in filename else ""

        if f_ext in ["png", "jpg", "jpeg", "webp", "gif"]:
            if not current_user and len(file_bytes) > 3 * 1024 * 1024:
                raise HTTPException(
                    status_code=400,
                    detail="Guest image uploads are limited to 3MB. Please sign in to upload larger files."
                )
            if len(file_bytes) > 10 * 1024 * 1024:
                raise HTTPException(status_code=400, detail=f"Image '{filename}' exceeds 10 MB limit.")
            image_items.append({
                "bytes": file_bytes,
                "mime_type": doc_file.content_type or f"image/{f_ext}",
                "filename": filename,
                "size": len(file_bytes),
            })
        else:
            if not current_user and len(file_bytes) > 5 * 1024 * 1024:
                raise HTTPException(
                    status_code=400,
                    detail="Guest document uploads are limited to 5MB. Please sign in to upload larger files."
                )
            if len(file_bytes) > 20 * 1024 * 1024:
                raise HTTPException(status_code=400, detail=f"File '{filename}' exceeds 20 MB limit.")
            parsed_pdf = None
            if f_ext == "pdf" and ocr_fn is not None:
                parsed_pdf = await parse_document_bytes(
                    file_bytes,
                    "pdf",
                    filename,
                    ocr_fn=ocr_fn,
                    ocr_max_pages=ocr_cfg.max_pages,
                    ocr_min_page_chars=ocr_cfg.min_page_chars,
                )
                if parsed_pdf["chunks"]:
                    extracted_doc = "\n\n".join(
                        f"--- Page {c['page_number']} ---\n{c['chunk_text']}"
                        for c in parsed_pdf["chunks"]
                    )
                else:
                    extracted_doc = "[Empty PDF]"
            else:
                extracted_doc = await asyncio.to_thread(extract_document_text, filename, file_bytes)
            pending_docs.append((filename, file_bytes, parsed_pdf))
            doc_blocks.append(f"<AttachedDocument name=\"{filename}\">\n{extracted_doc}\n</AttachedDocument>")

    if doc_blocks:
        prompt = "\n\n".join(doc_blocks) + f"\n\n{prompt}"

    if not (prompt or "").strip() and not skip_save_user_message:
        if image_items:
            prompt = "Describe this image."
            raw_display_prompt = prompt
        else:
            raise HTTPException(status_code=400, detail="Prompt cannot be empty.")

    return prompt, raw_display_prompt, image_items, pending_docs, ocr_fn


async def prepare_chat(
    db: AsyncSession, current_user: User | None, *, prompt: str, session_id: str | None,
    space_id: str | None, model: str | None, thinking: str | None, temporary_memory: bool,
    raw_images: list[UploadFile], raw_files: list[UploadFile], truncate_from_message_id: str | None,
    skip_save_user_message: bool, is_retry: bool,
) -> PreparedChat:
    prompt, raw_display_prompt, image_items, pending_docs, ocr_fn = await _read_uploads(
        current_user, prompt, raw_images, raw_files, skip_save_user_message
    )
    # Apply a Space default before the remembered account choice when the composer
    # did not explicitly pick a model. Verify saved choices still exist.
    explicit_model = model is not None
    preferences = None
    space_model_id = None
    if current_user and (model is None or thinking is None):
        preferences = await db.get(UserPreference, current_user.id)
    if current_user and model is None:
        if session_id:
            space_model_id = await db.scalar(
                select(Space.default_model_id).join(DbSession, DbSession.space_id == Space.id)
                .where(DbSession.id == session_id, DbSession.user_id == current_user.id)
            )
        elif space_id:
            try:
                requested_space = uuid.UUID(str(space_id))
            except ValueError:
                raise HTTPException(400, "Invalid space_id") from None
            space_model_id = await db.scalar(select(Space.default_model_id).where(
                Space.id == requested_space, Space.user_id == current_user.id,
            ))
        remembered = preferences.last_model_id if preferences else None
        if space_model_id or remembered:
            available = {item.id for item in await available_models(db, current_user.id)}
            model = next((choice for choice in (space_model_id, remembered) if choice in available), None)
    if thinking is None and preferences:
        thinking = preferences.thinking_mode

    # Resolve credentials and validate capabilities before writing the turn.
    provider, model_spec = await resolve_model(db, current_user.id if current_user else None, model, thinking)
    supports_vision = bool(model_spec and model_spec.supports_vision)
    ocr_image_texts: List[tuple[str, str]] = []
    if not supports_vision and image_items:
        prompt, ocr_image_texts = await _apply_non_vision_image_ocr(prompt, image_items, ocr_fn)

    chat = PreparedChat(
        prompt=prompt, raw_display_prompt=raw_display_prompt, model=model, thinking=thinking,
        provider=provider, model_spec=model_spec, supports_vision=supports_vision,
        image_items=image_items, pending_docs=pending_docs, ocr_fn=ocr_fn, ocr_image_texts=ocr_image_texts,
        has_uploads=bool(raw_images or raw_files), explicit_model=explicit_model, resolved_session_id=session_id,
    )
    async with _pending_uploads() as stored:
        if current_user:
            await _prepare_account(db, chat, session_id, truncate_from_message_id, skip_save_user_message,
                                   current_user, space_id, temporary_memory, is_retry, stored=stored)
            await db.commit()
        else:
            await _prepare_guest(db, chat, session_id, truncate_from_message_id, skip_save_user_message,
                                 stored=stored)
    # Guest uploads belong to the Mongo message as soon as append succeeds.
    # A subsequent failure releasing the PostgreSQL lock must not delete them.
    if not current_user:
        await db.commit()
    return chat


async def _prepare_account(
    db: AsyncSession, chat: PreparedChat, session_id: str | None, truncate_from_message_id: str | None,
    skip_save_user_message: bool, current_user: User, space_id: str | None, temporary_memory: bool,
    is_retry: bool, *, stored: list[dict],
):
    if session_id:
        stmt = select(DbSession).where(
            DbSession.id == session_uuid(session_id), DbSession.user_id == current_user.id,
        ).with_for_update()
        res = await db.execute(stmt)
        session = res.scalar_one_or_none()
        if not session:
            raise HTTPException(status_code=404, detail="Session not found")
    else:
        space_uuid = None
        if space_id:
            try:
                space_uuid = uuid.UUID(str(space_id))
            except ValueError:
                raise HTTPException(status_code=400, detail="Invalid space_id")
            sp_res = await db.execute(
                select(Space).where((Space.id == space_uuid) & (Space.user_id == current_user.id))
            )
            if not sp_res.scalar_one_or_none():
                raise HTTPException(status_code=404, detail="Space not found")

        chat.initial_title = fallback_session_title(chat.raw_display_prompt)
        chat.is_new_session = True
        session = DbSession(
            user_id=current_user.id,
            space_id=space_uuid,
            title=chat.initial_title,
            memory_excluded=temporary_memory is True or not current_user.memory_enabled,
            temporary_until=(datetime.now(dt_timezone.utc) + timedelta(hours=24)
                             if temporary_memory is True else None),
        )
        db.add(session)
        await db.flush()
        await db.refresh(session)

    if session.temporary_until and session.temporary_until <= datetime.now(dt_timezone.utc):
        raise HTTPException(status_code=410, detail="Temporary chat expired")
    chat.memory_excluded = session.memory_excluded
    mode = await db.scalar(select(Space.memory_mode).where(
        Space.id == session.space_id, Space.user_id == current_user.id
    )) if session.space_id else "default"
    if chat.memory_excluded or not current_user.memory_enabled or mode == "off":
        memory_access = "off"
    elif not current_user.memory_learning:
        memory_access = "read"
    elif mode == "default" and current_user.memory_share:
        memory_access = "share"
    else:
        memory_access = "local"
    chat.resolved_session_id = str(session.id)
    chat.resolved_space_id = str(session.space_id) if session.space_id else None

    previous_lease = await db.get(ChatTurnLease, session.id)
    if previous_lease:
        if previous_lease.expires_at > datetime.now(dt_timezone.utc):
            raise HTTPException(409, "Wait for the reply to finish.")
        await db.delete(previous_lease)
        await db.flush()
        if previous_lease.owns_prompt:
            await discard_account_prompt(
                db, session.id, previous_lease.prompt_id, previous_lease.restore_prompt_id,
                remove_empty_chat=False,
            )

    # Editing a prompt adds a version beside it; what followed the old one stays there.
    edited_msg = None
    if session_id and truncate_from_message_id and not skip_save_user_message:
        try:
            await link_chain(db, session.id)
            edited_msg = await db.scalar(
                select(Message).where(
                    Message.id == uuid.UUID(str(truncate_from_message_id)),
                    Message.session_id == session.id, Message.role == "user",
                )
            )
        except ValueError:
            pass

    existing_turn_msg = None
    if skip_save_user_message and session_id:
        existing_turn_msg = (
            await db.execute(
                select(Message)
                .where((Message.session_id == session.id) & (Message.role == "user") & (Message.is_active.is_(True)))
                .order_by(desc(Message.created_at))
                .limit(1)
            )
        ).scalar_one_or_none()
        if not existing_turn_msg and truncate_from_message_id:
            raise HTTPException(status_code=409, detail="The latest reply changed. Refresh the chat and try again.")

    if existing_turn_msg:
        chain = await link_chain(db, session.id)
        latest = chain[-1] if chain else None
        if latest and latest.role in ("model", "assistant") and latest.parent_id == existing_turn_msg.id:
            chat.regenerate_message_id = str(latest.id)
        if truncate_from_message_id and truncate_from_message_id != chat.regenerate_message_id:
            raise HTTPException(status_code=409, detail="The latest reply changed. Refresh the chat and try again.")
        chat.saved_user_msg_id = str(existing_turn_msg.id)
        chat.prompt = existing_turn_msg.content
        await _restore_attachments(chat, existing_turn_msg.meta)
    else:
        last_seq_stmt = (
            select(func.coalesce(func.max(Message.turn_seq), 0))
            .where((Message.session_id == session.id) & (Message.is_active.is_(True)))
        )
        current_turn_seq = ((await db.execute(last_seq_stmt)).scalar() or 0) + 1
        if edited_msg:
            current_turn_seq = edited_msg.turn_seq or current_turn_seq
            parent_id = edited_msg.parent_id
        else:
            chain = await link_chain(db, session.id)
            parent_id = chain[-1].id if chain else None

        # Persist the prompt and its file references together before streaming.
        reused_attachments = bool(edited_msg and not chat.has_uploads)
        if reused_attachments:
            await _restore_attachments(chat, edited_msg.meta, edited_content=edited_msg.content)
        else:
            chat.all_user_att_metas = await _store_chat_uploads(db, current_user.id, session.id, chat.image_items, chat.pending_docs, stored=stored)
            for img_name, extracted_text in chat.ocr_image_texts:
                chunks = [
                    {
                        "page_number": 1,
                        "chunk_text": c["chunk_text"],
                        "metadata": {"ocr_used": True},
                    }
                    for c in chunk_code_or_markdown(extracted_text, path=img_name)
                ]
                if chunks:
                    await ingest_source_document(
                        db,
                        current_user.id,
                        session_id=session.id,
                        source_kind="file",
                        filename=img_name,
                        file_type=img_name.split(".")[-1].lower() if "." in img_name else "png",
                        storage_key=None,
                        doc_metadata={"ocr_used": True, "ocr_pages": [1], "attachment_image": True},
                        chunks=chunks,
                    )
        user_meta_payload = {"has_image": bool(chat.image_items)}
        if chat.prompt != chat.raw_display_prompt:
            user_meta_payload["display_content"] = chat.raw_display_prompt
        if chat.all_user_att_metas:
            user_meta_payload["attachment"] = chat.all_user_att_metas[0]
            user_meta_payload["attachments"] = chat.all_user_att_metas

        new_user_msg = Message(
            session_id=session.id,
            user_id=current_user.id,
            turn_seq=current_turn_seq,
            role="user",
            content=chat.prompt,
            meta=user_meta_payload,
            memory_access=memory_access,
            parent_id=parent_id,
            # Another version takes over in select_version below.
            is_selected=not edited_msg,
            is_active=not edited_msg,
        )
        if not edited_msg and chat.model_spec:
            if chat.explicit_model:
                chat.remembered_preferences["last_model_id"] = chat.model_spec.id
            if chat.model_spec.supports_thinking and chat.thinking is not None:
                chat.remembered_preferences["thinking_mode"] = normalize_thinking(chat.thinking)
            await write_preferences(db, current_user.id, **chat.remembered_preferences)
        chat.restore_prompt_id = await save_account_prompt(
            db, session, new_user_msg, edited_msg, preserve_branch=not is_retry, commit=False
        )
        await db.refresh(new_user_msg)
        chat.saved_user_msg_id = str(new_user_msg.id)

    # Fetch prior message history from Postgres (excluding current turn message)
    msg_stmt = (
        select(Message)
        .where(
            (Message.session_id == session.id) & (Message.is_active.is_(True)) &
            (Message.created_at < (existing_turn_msg or new_user_msg).created_at)
        )
        .order_by(Message.created_at.asc())
    )
    msg_res = await db.execute(msg_stmt)
    chat.history = [
        {"role": m.role, "content": m.content, "meta": m.meta or {}, "created_at": m.created_at}
        for m in msg_res.scalars().all()
        if m.role in ["user", "model", "assistant"]
    ]
    db.add(ChatTurnLease(
        session_id=session.id, prompt_id=uuid.UUID(chat.saved_user_msg_id), lease_id=chat.lease_id,
        owns_prompt=existing_turn_msg is None,
        restore_prompt_id=uuid.UUID(chat.restore_prompt_id) if chat.restore_prompt_id else None,
        expires_at=datetime.now(dt_timezone.utc) + timedelta(seconds=15),
    ))


async def _prepare_guest(
    db: AsyncSession, chat: PreparedChat, session_id: str | None, truncate_from_message_id: str | None,
    skip_save_user_message: bool, *, stored: list[dict],
):
    # GUEST USER: Store in MongoDB
    guest_doc = None
    edited_guest_message = None
    if session_id:
        await lock_guest_session(db, session_id)
        if await guest_session_unavailable(db, session_id):
            raise HTTPException(404, "Session not found")
        before = await get_guest_session(session_id)
        if guest_lease_active(before):
            raise HTTPException(409, "Wait for the reply to finish.")
        if before and before.get("preview_prompt_id"):
            stale_lease = before["preview_prompt_id"]
            if before.get("preview_owns_prompt"):
                stale_prompt = next((m for m in before.get("messages", []) if m.get("id") == stale_lease), None)
                if await discard_trailing_guest_user_message(session_id, stale_lease, lease_id=stale_lease):
                    keys = {item.get("storage_key") for item in attachments_from((stale_prompt or {}).get("metadata"))}
                    latest = await get_guest_session(session_id)
                    for message in (latest or {}).get("messages", []):
                        keys.difference_update(item.get("storage_key") for item in attachments_from(message.get("metadata")))
                    await queue_attachment_cleanup(db, keys)
            await release_guest_turn(session_id, stale_lease)
            before = await get_guest_session(session_id)
        if truncate_from_message_id and not skip_save_user_message:
            edited_guest_message = next((m for m in (before or {}).get("messages", [])
                                         if m.get("id") == truncate_from_message_id and m.get("role") == "user"), None)
            guest_doc = await truncate_guest_session_messages(session_id, truncate_from_message_id)
        else:
            guest_doc = before
        if not guest_doc:
            if skip_save_user_message and truncate_from_message_id:
                raise HTTPException(status_code=404, detail="Session not found")
            # Initialize document if not yet saved
            chat.initial_title = fallback_session_title(chat.raw_display_prompt)
            chat.is_new_session = True
            guest_doc = await create_or_update_guest_session(session_id=session_id, title=chat.initial_title, model=chat.model)
        chat.resolved_session_id = str(guest_doc["_id"])
    else:
        chat.resolved_session_id = str(uuid.uuid4())
        chat.initial_title = fallback_session_title(chat.raw_display_prompt)
        chat.is_new_session = True
        await create_or_update_guest_session(session_id=chat.resolved_session_id, title=chat.initial_title, model=chat.model)

    existing_guest_user = None
    guest_msgs = guest_doc.get("messages", []) if guest_doc else []
    if skip_save_user_message:
        latest = guest_msgs[-1] if guest_msgs else None
        if latest and latest.get("role") in ("model", "assistant") and len(guest_msgs) > 1:
            previous = guest_msgs[-2]
            if previous.get("role") == "user":
                chat.regenerate_message_id = latest.get("id")
                existing_guest_user = previous
        elif latest and latest.get("role") == "user":
            existing_guest_user = latest
        if truncate_from_message_id and truncate_from_message_id != chat.regenerate_message_id:
            raise HTTPException(status_code=409, detail="The latest reply changed. Refresh the chat and try again.")

    if existing_guest_user:
        await lease_existing_guest_turn(chat.resolved_session_id, str(chat.lease_id))
        chat.saved_user_msg_id = existing_guest_user.get("id")
        chat.prompt = existing_guest_user.get("content", chat.prompt)
        await _restore_attachments(chat, existing_guest_user.get("metadata"))
        guest_msgs = guest_msgs[:-(2 if chat.regenerate_message_id else 1)]
    chat.history = [
        {"role": m["role"], "content": m["content"], "meta": m.get("metadata") or {}}
        for m in guest_msgs if m.get("role") in ("user", "model", "assistant")
    ]
    if not existing_guest_user:
        reused_attachments = bool(edited_guest_message and not chat.has_uploads)
        if reused_attachments:
            await _restore_attachments(chat, edited_guest_message.get("metadata"),
                                       edited_content=edited_guest_message.get("content", ""))
        else:
            chat.all_user_att_metas = await _store_chat_uploads(db, None, chat.resolved_session_id, chat.image_items, chat.pending_docs, stored=stored)
        guest_user_meta = {"has_image": bool(chat.image_items)}
        if chat.prompt != chat.raw_display_prompt:
            guest_user_meta["display_content"] = chat.raw_display_prompt
        if chat.all_user_att_metas:
            guest_user_meta["attachment"] = chat.all_user_att_metas[0]
            guest_user_meta["attachments"] = chat.all_user_att_metas
        chat.saved_user_msg_id = str(uuid.uuid4())
        guest_user_turn = {
            "id": chat.saved_user_msg_id,
            "role": "user",
            "content": chat.prompt,
            "metadata": guest_user_meta,
            "created_at": datetime.now(dt_timezone.utc).isoformat()
        }
        await append_guest_message(
            session_id=chat.resolved_session_id, message=guest_user_turn, create=False, lease_id=chat.saved_user_msg_id,
        )
        chat.lease_id = uuid.UUID(chat.saved_user_msg_id)
