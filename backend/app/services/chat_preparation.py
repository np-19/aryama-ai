from collections.abc import Callable
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
import logging
import uuid
from datetime import datetime, timedelta, timezone as dt_timezone
from typing import List

import anyio
from fastapi import HTTPException, UploadFile
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import case, desc, func, select, update

from app.db.database import AsyncSessionLocal
from app.db.models import Session as DbSession, Message, StoredFile, User, Space, UserPreference, ChatTurnLease
from app.services.document_ingest import chunk_code_or_markdown, ingest_scoped_document, ingest_source_document
from app.services.chat_turns import discard_account_prompt, save_account_prompt
from app.services.session_titles import fallback_session_title
from app.services.user_preferences import write_preferences
from app.providers.models import normalize_thinking
from app.services.attachment_cleanup import queue_attachment_cleanup
from app.services.attachment_storage import (
    attachments_from, delete_stored_attachments, load_attached_images, preview_content_type, save_attachment,
)
from app.services.storage_quota import add_stored_file, assert_storage_quota
from app.db.guest_sessions import (
    get_guest_session, create_or_update_guest_session, append_guest_message,
    guest_lease_active, lease_existing_guest_turn, release_guest_turn, truncate_guest_session_messages,
)
from app.db.branches import link_chain, position_prompt, latest_reply_id
from app.db.session_claims import guest_session_unavailable, lock_guest_session, session_uuid
from app.services.provider_connections import available_models, resolve_model

from app.providers.base import BaseLLMProvider
from app.providers.catalog import ModelSpec

from app.services.chat_uploads import (
    PendingChatDocument, _apply_non_vision_image_ocr, _read_uploads, resolve_existing_attachments,
)
from app.services.chat_input_limits import (
    MAX_CHAT_ATTACHMENT_BYTES, MAX_CHAT_IMAGE_BYTES, prepend_attachment_context, validate_chat_input,
)


logger = logging.getLogger(__name__)


@asynccontextmanager
async def _pending_uploads():
    """Only newly stored files belong to this preparation attempt."""
    stored = []
    try:
        yield stored
    except BaseException:
        keys = {item["storage_key"] for item in stored if item.get("storage_key") and not item.get("linked_file")}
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


async def _store_chat_uploads(db, user_id, session_id, images, documents, *, stored: list[dict], linked_docs: list[dict] = ()):
    new_images = [img for img in images if not img.get("existing_file")]
    add_bytes = sum(len(img["bytes"]) for img in new_images) + sum(doc.size for doc in documents)
    add_files = len(new_images) + len(documents)
    if add_files > 0:
        await assert_storage_quota(db, user_id, add_bytes=add_bytes, add_files=add_files)

    created_file_ids: list[uuid.UUID] = []
    for img in images:
        existing = img.get("existing_file")
        if existing is not None:
            stored.append({
                "id": str(existing.id),
                "file_id": str(existing.id),
                "linked_file": True,
                "filename": existing.filename,
                "size": existing.size_bytes,
                "is_image": True,
                "mime_type": img["mime_type"],
                "preview_content_type": preview_content_type(img["bytes"]),
                "storage_key": existing.storage_key,
            })
            continue
        meta = await save_attachment(
            img["filename"], img["bytes"], user_id=user_id, mime_type=img["mime_type"], is_image=True,
        )
        if img.get("ocr_used"):
            meta["ocr_used"] = True
        if img.get("ocr_warnings"):
            meta["ocr_warnings"] = img["ocr_warnings"]
        fid = uuid.UUID(meta["id"])
        add_stored_file(
            db,
            file_id=fid,
            user_id=user_id,
            storage_key=meta["storage_key"],
            filename=meta["filename"],
            mime_type=meta["mime_type"],
            size_bytes=meta["size"],
            sha256=meta.get("sha256"),
            origin="chat_image",
            session_id=session_id,
        )
        created_file_ids.append(fid)
        stored.append(meta)
    for item in linked_docs:
        stored.append(item)
    for pending in documents:
        data = await pending.upload.read(pending.size + 1)
        if len(data) != pending.size:
            raise HTTPException(400, "The attachment changed while preparing the message.")
        doc = await ingest_scoped_document(
            db, user_id, pending.filename, data, session_id=session_id, parsed=pending.parsed
        )
        meta = {"id": str(doc.id), "filename": doc.filename, "size": len(data),
                "is_image": False, "storage_key": doc.storage_key}
        if getattr(doc, "ocr_used", False):
            meta["ocr_used"] = True
            meta["ocr_pages"] = getattr(doc, "ocr_pages", [])
        if getattr(doc, "ocr_warnings", None):
            meta["ocr_warnings"] = doc.ocr_warnings
        add_stored_file(
            db,
            file_id=doc.id,
            user_id=user_id,
            storage_key=doc.storage_key,
            filename=doc.filename,
            mime_type=getattr(doc, "_stored_mime", "application/octet-stream"),
            size_bytes=getattr(doc, "_stored_size", len(data)),
            sha256=doc.content_hash,
            origin="chat_document",
            session_id=session_id,
            document_id=doc.id,
        )
        created_file_ids.append(doc.id)
        stored.append(meta)
        del data
    return stored, created_file_ids


def _reuse_edited_prompt(old_content, old_meta, new_prompt):
    display = (old_meta or {}).get("display_content")
    if isinstance(display, str) and old_content.endswith(f"\n\n{display}"):
        return prepend_attachment_context([old_content.removesuffix(f"\n\n{display}")], new_prompt)
    return new_prompt


async def load_model_history(db, session_id, before, summary_until=None):
    messages = select(Message.role, Message.content, Message.meta, Message.created_at).where(
        Message.session_id == session_id, Message.is_active.is_(True),
        Message.created_at < before, Message.role.in_(("user", "model", "assistant")),
    )
    if summary_until is None:
        statement = messages.order_by(Message.created_at.asc())
    else:
        # Preserve the recent context used by retrieval and attachment hints. Older
        # compacted replies still reserve their ordinal and retain saved tool data.
        ranked = messages.add_columns(
            func.row_number().over(order_by=(Message.created_at.desc(), Message.id.desc())).label("recency"),
        ).subquery()
        full = (ranked.c.created_at > summary_until) | (ranked.c.recency <= 12)
        statement = select(
            ranked.c.role, case((full, ranked.c.content), else_="").label("content"),
            case((full, ranked.c.meta), (ranked.c.role != "user",
                 func.jsonb_build_object("tools", ranked.c.meta["tools"]))).label("meta"),
            ranked.c.created_at,
        ).order_by(ranked.c.recency.desc())
    return [
        {"role": row.role, "content": row.content, "meta": row.meta or {}, "created_at": row.created_at}
        for row in (await db.execute(statement)).all()
    ]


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
    pending_docs: list[PendingChatDocument]
    ocr_fn: Callable | None
    ocr_image_texts: list[tuple[str, str]]
    has_uploads: bool
    explicit_model: bool
    existing_file_ids: list[str] = field(default_factory=list)
    linked_doc_metas: list[dict] = field(default_factory=list)
    resolved_session_id: str | None = None
    resolved_space_id: str | None = None
    is_new_session: bool = False
    initial_title: str | None = None
    regenerate_message_id: str | None = None
    restore_prompt_id: str | None = None
    saved_user_msg_id: str | None = None
    remembered_preferences: dict = field(default_factory=dict)
    history: list[dict] = field(default_factory=list)
    history_summary: tuple[str, datetime | None] | None = None
    lease_id: uuid.UUID = field(default_factory=uuid.uuid4)
    all_user_att_metas: list[dict] = field(default_factory=list)
    memory_excluded: bool = False


async def _restore_attachments(db, user_id, chat: PreparedChat, metadata: dict | None, *, edited_content: str | None = None):
    """Reuse the original upload and OCR context on edits and regenerations."""
    chat.all_user_att_metas = attachments_from(metadata)
    if edited_content is None and chat.image_items:
        validate_chat_input(chat.prompt, len(chat.image_items) if chat.supports_vision else 0, chat.model_spec)
        return
    chat.image_items = await load_attached_images(
        metadata, user_id=user_id, db=db, max_file_bytes=MAX_CHAT_IMAGE_BYTES, max_total_bytes=MAX_CHAT_ATTACHMENT_BYTES,
    )
    if edited_content is not None:
        chat.prompt = _reuse_edited_prompt(edited_content, metadata, chat.prompt)
    if not chat.supports_vision and chat.image_items and "[Attached image OCR:" not in chat.prompt:
        chat.prompt, _ = await _apply_non_vision_image_ocr(chat.prompt, chat.image_items, chat.ocr_fn)
    validate_chat_input(chat.prompt, len(chat.image_items) if chat.supports_vision else 0, chat.model_spec)


async def prepare_chat(
    db: AsyncSession, current_user: User | None, *, prompt: str, session_id: str | None,
    space_id: str | None, model: str | None, thinking: str | None, temporary_memory: bool,
    raw_images: list[UploadFile], raw_files: list[UploadFile], truncate_from_message_id: str | None,
    skip_save_user_message: bool, is_retry: bool, existing_file_ids: list[str] | None = None,
) -> PreparedChat:
    existing_ids = list(existing_file_ids or [])
    prompt, raw_display_prompt, image_items, pending_docs, ocr_fn = await _read_uploads(
        current_user, prompt, raw_images, raw_files, skip_save_user_message,
        existing_count=len(existing_ids),
    )
    linked_doc_metas: list[dict] = []
    if current_user and existing_ids:
        prompt, linked_doc_metas = await resolve_existing_attachments(
            db, current_user.id, existing_ids, prompt, image_items, ocr_fn,
            remaining_bytes=MAX_CHAT_ATTACHMENT_BYTES - sum(len(img["bytes"]) for img in image_items)
            - sum(doc.size for doc in pending_docs),
        )
        if not (raw_display_prompt or "").strip() and not skip_save_user_message:
            raw_display_prompt = "Describe this image." if image_items and not linked_doc_metas else "Analyze this attached document."
            prompt += raw_display_prompt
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
    if prompt != raw_display_prompt and prompt.endswith(f"\n\n{raw_display_prompt}"):
        prompt = prepend_attachment_context([prompt.removesuffix(f"\n\n{raw_display_prompt}")], raw_display_prompt)
    validate_chat_input(prompt, len(image_items) if supports_vision else 0, model_spec)

    chat = PreparedChat(
        prompt=prompt, raw_display_prompt=raw_display_prompt, model=model, thinking=thinking,
        provider=provider, model_spec=model_spec, supports_vision=supports_vision,
        image_items=image_items, pending_docs=pending_docs, ocr_fn=ocr_fn, ocr_image_texts=ocr_image_texts,
        has_uploads=bool(raw_images or raw_files or existing_ids), explicit_model=explicit_model,
        resolved_session_id=session_id, existing_file_ids=existing_ids, linked_doc_metas=linked_doc_metas,
    )
    async with _pending_uploads() as stored:
        if current_user:
            await _prepare_account(db, chat, session_id, truncate_from_message_id, skip_save_user_message,
                                   current_user, space_id, temporary_memory, is_retry, stored=stored)
        else:
            await _prepare_guest(db, chat, session_id, truncate_from_message_id, skip_save_user_message)
        await db.commit()
    chat.pending_docs.clear()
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
        chat.regenerate_message_id = await latest_reply_id(db, session.id, existing_turn_msg.id)
        if truncate_from_message_id and truncate_from_message_id != chat.regenerate_message_id:
            raise HTTPException(status_code=409, detail="The latest reply changed. Refresh the chat and try again.")
        chat.saved_user_msg_id = str(existing_turn_msg.id)
        display = (existing_turn_msg.meta or {}).get("display_content")
        chat.prompt = (
            _reuse_edited_prompt(existing_turn_msg.content, existing_turn_msg.meta, display)
            if isinstance(display, str) and existing_turn_msg.content.endswith(f"\n\n{display}")
            else existing_turn_msg.content
        )
        await _restore_attachments(db, current_user.id, chat, existing_turn_msg.meta)
    else:
        # Persist the prompt and its file references together before streaming.
        reused_attachments = bool(edited_msg and not chat.has_uploads)
        created_file_ids: list[uuid.UUID] = []
        if reused_attachments:
            await _restore_attachments(db, current_user.id, chat, edited_msg.meta, edited_content=edited_msg.content)
        else:
            chat.all_user_att_metas, created_file_ids = await _store_chat_uploads(
                db, current_user.id, session.id, chat.image_items, chat.pending_docs,
                stored=stored, linked_docs=chat.linked_doc_metas,
            )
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
            role="user",
            content=chat.prompt,
            meta=user_meta_payload,
            memory_access=memory_access,
        )
        await position_prompt(db, new_user_msg, edited_msg)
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
        if created_file_ids:
            await db.execute(
                update(StoredFile).where(StoredFile.id.in_(created_file_ids)).values(message_id=new_user_msg.id)
            )
        chat.saved_user_msg_id = str(new_user_msg.id)

    summary_until = session.context_summary_until if session.context_summary else None
    chat.history_summary = (session.context_summary, summary_until) if summary_until else ("", None)
    chat.history = await load_model_history(
        db, session.id, (existing_turn_msg or new_user_msg).created_at, summary_until,
    )
    db.add(ChatTurnLease(
        session_id=session.id, prompt_id=uuid.UUID(chat.saved_user_msg_id), lease_id=chat.lease_id,
        owns_prompt=existing_turn_msg is None,
        restore_prompt_id=uuid.UUID(chat.restore_prompt_id) if chat.restore_prompt_id else None,
        expires_at=datetime.now(dt_timezone.utc) + timedelta(seconds=15),
    ))


async def _prepare_guest(
    db: AsyncSession, chat: PreparedChat, session_id: str | None, truncate_from_message_id: str | None,
    skip_save_user_message: bool,
):
    guest_doc = None
    edited_guest_message = None
    if session_id:
        await lock_guest_session(db, session_id)
        if await guest_session_unavailable(db, session_id):
            raise HTTPException(404, "Session not found")
        before = await get_guest_session(session_id, db=db, lock=True)
        if guest_lease_active(before):
            raise HTTPException(409, "Wait for the reply to finish.")
        if before and before.get("preview_prompt_id"):
            stale_lease = before["preview_prompt_id"]
            if before.get("preview_owns_prompt"):
                from app.db.guest_sessions import discard_trailing_guest_user_message
                await discard_trailing_guest_user_message(session_id, stale_lease, lease_id=stale_lease, db=db)
            await release_guest_turn(session_id, stale_lease, db=db)
            before = await get_guest_session(session_id, db=db, lock=True)
        if truncate_from_message_id and not skip_save_user_message:
            edited_guest_message = next((m for m in (before or {}).get("messages", [])
                                         if m.get("id") == truncate_from_message_id and m.get("role") == "user"), None)
            guest_doc = await truncate_guest_session_messages(session_id, truncate_from_message_id, db=db)
        else:
            guest_doc = before
        if not guest_doc:
            if skip_save_user_message and truncate_from_message_id:
                raise HTTPException(status_code=404, detail="Session not found")
            chat.initial_title = fallback_session_title(chat.raw_display_prompt)
            chat.is_new_session = True
            guest_doc = await create_or_update_guest_session(db=db, session_id=session_id, title=chat.initial_title, model=chat.model)
        chat.resolved_session_id = str(guest_doc["_id"])
    else:
        chat.resolved_session_id = str(uuid.uuid4())
        chat.initial_title = fallback_session_title(chat.raw_display_prompt)
        chat.is_new_session = True
        await create_or_update_guest_session(db=db, session_id=chat.resolved_session_id, title=chat.initial_title, model=chat.model)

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
        await lease_existing_guest_turn(chat.resolved_session_id, str(chat.lease_id), db=db)
        chat.saved_user_msg_id = existing_guest_user.get("id")
        chat.prompt = existing_guest_user.get("content", chat.prompt)
        guest_msgs = guest_msgs[:-(2 if chat.regenerate_message_id else 1)]
    chat.history = [
        {"role": m["role"], "content": m["content"], "meta": m.get("metadata") or {}}
        for m in guest_msgs if m.get("role") in ("user", "model", "assistant")
    ]
    if not existing_guest_user:
        guest_user_meta = {}
        if chat.prompt != chat.raw_display_prompt:
            guest_user_meta["display_content"] = chat.raw_display_prompt
        chat.saved_user_msg_id = str(uuid.uuid4())
        guest_user_turn = {
            "id": chat.saved_user_msg_id,
            "role": "user",
            "content": chat.prompt,
            "metadata": guest_user_meta,
            "created_at": datetime.now(dt_timezone.utc).isoformat()
        }
        await append_guest_message(
            session_id=chat.resolved_session_id, message=guest_user_turn, db=db, create=False, lease_id=chat.saved_user_msg_id,
        )
        chat.lease_id = uuid.UUID(chat.saved_user_msg_id)
