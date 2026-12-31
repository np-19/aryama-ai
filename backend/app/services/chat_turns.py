"""Persistence for the prompt opened by a Chat stream and its eventual reply."""
from enum import Enum, auto
import asyncio
import logging
import uuid
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional

from sqlalchemy import delete, desc, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.branches import position_prompt, write_reply, select_version
from app.db.database import AsyncSessionLocal
from app.db.models import ChatTurnLease, Document, Message, Session as DbSession, StoredFile
from app.services.attachment_cleanup import clean_queued_attachments, queue_attachment_cleanup
from app.services.attachment_storage import attachments_from
from app.services.storage_quota import delete_stored_files_by_keys

logger = logging.getLogger(__name__)


async def save_account_prompt(
    db: AsyncSession,
    chat: DbSession,
    prompt: Message,
    edited_prompt: Optional[Message],
    *,
    preserve_branch: bool = True,
    commit: bool = True,
) -> Optional[str]:
    """Commit the new prompt and return the version to restore if Stop undoes it."""
    db.add(prompt)
    restore_id = None
    if edited_prompt is not None:
        await db.flush()
        answered = (
            await db.scalar(select(func.count(Message.id)).where(Message.parent_id == edited_prompt.id))
            if preserve_branch
            else 0
        )
        await select_version(db, chat, prompt)
        if answered:
            restore_id = str(edited_prompt.id)
        else:
            # Retries and unanswered versions do not create a branch.
            await db.delete(edited_prompt)
    chat.updated_at = datetime.now(timezone.utc)
    if commit:
        await db.commit()
    else:
        await db.flush()
    return restore_id


async def discard_account_prompt(session, sid, prompt_id, restore_prompt_id=None, *, remove_empty_chat=True):
    newest = (
        await session.execute(
            select(Message).where((Message.session_id == sid) & (Message.is_active.is_(True)))
            .order_by(desc(Message.created_at)).limit(1)
        )
    ).scalar_one_or_none()
    if newest is not None and newest.role == "user" and str(newest.id) == str(prompt_id):
        attachment_keys = {
            item["storage_key"] for item in attachments_from(newest.meta)
            if item.get("storage_key") and not item.get("linked_file")
        }
        await session.delete(newest)
        await session.flush()
        from app.services.memory_evidence import refresh_branch_evidence
        await refresh_branch_evidence(session, sid)
        # An edit that got no answer: go back to the version it replaced, or
        # the newest one left if that had no answer either.
        if restore_prompt_id:
            before = await session.get(Message, uuid.UUID(str(restore_prompt_id)))
        else:
            before = await session.scalar(
                select(Message).where(
                    (Message.session_id == sid) & (Message.role == "user") &
                    (Message.parent_id.is_not_distinct_from(newest.parent_id)) &
                    (Message.id != newest.id)
                ).order_by(desc(Message.created_at)).limit(1)
            )
        chat = await session.get(DbSession, sid)
        if before is not None and chat is not None:
            await select_version(session, chat, before)
        if attachment_keys:
            remaining = await session.scalars(select(Message.meta).where(Message.session_id == sid))
            attachment_keys.difference_update(
                item.get("storage_key") for meta in remaining for item in attachments_from(meta)
            )
            if attachment_keys:
                owned = set(await session.scalars(select(StoredFile.storage_key).where(
                    StoredFile.session_id == sid, StoredFile.storage_key.in_(attachment_keys)
                )))
                doc_owned = set(await session.scalars(select(Document.storage_key).where(
                    Document.session_id == sid, Document.storage_key.in_(attachment_keys)
                )))
                attachment_keys &= (owned | doc_owned)
                if attachment_keys:
                    await session.execute(delete(Document).where(
                        Document.session_id == sid, Document.storage_key.in_(attachment_keys)
                    ))
                    await delete_stored_files_by_keys(session, attachment_keys)
        if chat is not None and remove_empty_chat:
            has_remaining_msg = (
                await session.scalar(select(Message.id).where(Message.session_id == sid).limit(1))
                is not None
            )
            has_remaining_doc = (
                await session.scalar(select(Document.id).where(Document.session_id == sid).limit(1))
                is not None
            )
            if not has_remaining_msg and not has_remaining_doc:
                await session.delete(chat)
        return await queue_attachment_cleanup(session, attachment_keys)
    return set()


class SaveFailure(Enum):
    SESSION_DELETED = auto()
    SUPERSEDED = auto()
    EMPTY_REGENERATION = auto()
    WRITE_FAILED = auto()


class ChatTurnPersistence:
    def __init__(
        self, *, session_id, user_id, model_id, prompt_id, edited_message_id,
        regenerate_message_id, session_deleted,
    ):
        self.session_id = session_id
        self.user_id = user_id
        self.model_id = model_id
        self.prompt_id = prompt_id
        self.edited_message_id = edited_message_id
        self.regenerate_message_id = regenerate_message_id
        self.session_deleted = session_deleted
        self.lease_id = None
        self.guest_lease_id = None

    async def discard_unanswered_prompt(self) -> None:
        """Delete this session's newest user message if no reply follows it (Stop before any text)."""
        if not self.prompt_id or self.session_deleted():
            return
        if not self.user_id:
            # Guest user messages are stored in PostgreSQL before the reply starts.
            from app.db.guest_sessions import discard_trailing_guest_user_message
            try:
                await discard_trailing_guest_user_message(self.session_id, self.prompt_id, lease_id=self.guest_lease_id)
            except Exception as e:
                logger.warning(f"Could not discard the stopped guest message: {e}")
            return
        try:
            sid = uuid.UUID(str(self.session_id))
            async with AsyncSessionLocal() as session:
                if self.lease_id is not None:
                    chat = await session.get(DbSession, sid, with_for_update=True)
                    lease = await session.get(ChatTurnLease, sid)
                    if not chat or not lease or lease.lease_id != self.lease_id:
                        return
                keys = await discard_account_prompt(session, sid, self.prompt_id, self.edited_message_id)
                await session.commit()
            await clean_queued_attachments(keys)
        except Exception as e:
            logger.warning(f"Could not discard the stopped message: {e}")

    async def save_reply(
        self,
        final_text: str,
        user_prompt: str,
        turn_executed_tools: List[Dict[str, Any]],
        turn_images: List[str],
        turn_usage: Dict[str, Any],
        mem_ctx: Dict[str, Any],
        image_attachment_metas: Optional[List[Dict[str, Any]]] = None,
        image_attachment_meta: Optional[Dict[str, Any]] = None,
        current_img_atts: Optional[List[Dict[str, Any]]] = None,
        interrupted: bool = False,
        user_message_already_persisted: bool = False,
        stop_reason: Optional[str] = None,
        reasoning: Optional[str] = None,
        reasoning_duration_ms: Optional[int] = None,
    ) -> str | SaveFailure:
        if self.session_deleted():
            return SaveFailure.SESSION_DELETED
        replacing_reply = self.regenerate_message_id is not None
        if replacing_reply and (
            (not (final_text or "").strip() and not turn_images)
            or (interrupted and stop_reason in (None, "error"))
        ):
            return SaveFailure.EMPTY_REGENERATION
        try:
            if self.user_id:
                async with AsyncSessionLocal() as session:
                    uid = uuid.UUID(str(self.user_id))
                    sid = uuid.UUID(str(self.session_id))

                    if self.lease_id is not None:
                        chat = await session.get(DbSession, sid, with_for_update=True)
                        lease = await session.get(ChatTurnLease, sid)
                        if not chat or not lease or lease.lease_id != self.lease_id:
                            return SaveFailure.SUPERSEDED

                    last_seq_stmt = (
                        select(func.coalesce(func.max(Message.turn_seq), 0))
                        .where((Message.session_id == sid) & (Message.is_active.is_(True)))
                    )
                    last_seq = (await session.execute(last_seq_stmt)).scalar() or 0

                    user_msg_stmt = (
                        select(Message)
                        .where(
                            (Message.session_id == sid) &
                            (Message.turn_seq == last_seq) &
                            (Message.is_active.is_(True)) &
                            (Message.role == "user")
                        )
                        .order_by(desc(Message.created_at))
                    )
                    if self.prompt_id:
                        user_msg_stmt = select(Message).where(
                            (Message.id == uuid.UUID(str(self.prompt_id))) & (Message.session_id == sid)
                        )
                    existing_user_msg = (await session.execute(user_msg_stmt.limit(1))).scalar_one_or_none()
                    if self.prompt_id and existing_user_msg is None:
                        return SaveFailure.SUPERSEDED
                    if not existing_user_msg and not user_message_already_persisted:
                        current_turn_seq = last_seq + 1
                        all_att_metas = list(image_attachment_metas or [])
                        if not all_att_metas and image_attachment_meta:
                            all_att_metas = [image_attachment_meta]
                        user_meta_payload = {"has_image": bool(current_img_atts)}
                        if all_att_metas:
                            user_meta_payload["attachment"] = all_att_metas[0]
                            user_meta_payload["attachments"] = all_att_metas

                        user_msg = Message(
                            session_id=sid,
                            user_id=uid,
                            turn_seq=current_turn_seq,
                            role="user",
                            content=user_prompt,
                            meta=user_meta_payload
                        )
                        await position_prompt(session, user_msg, None)
                        session.add(user_msg)
                        await session.flush()
                        prompt_id = user_msg.id
                    else:
                        current_turn_seq = (existing_user_msg.turn_seq if existing_user_msg else last_seq) or 1
                        prompt_id = existing_user_msg.id if existing_user_msg else None

                    model_meta_payload = {
                        "tools": turn_executed_tools,
                        "images": turn_images,
                        "model": self.model_id,
                        "usage": turn_usage,
                        "memories_used": mem_ctx.get("references", []),
                        "interrupted": bool(interrupted),
                        # "stopped" = the user pressed Stop; otherwise an error cut the reply short.
                        "stop_reason": stop_reason or ("error" if interrupted else None),
                    }
                    if reasoning:
                        model_meta_payload["reasoning"] = reasoning
                        if reasoning_duration_ms is not None:
                            model_meta_payload["reasoning_duration_ms"] = reasoning_duration_ms
                    memory_access = getattr(existing_user_msg, "memory_access", "local")
                    if not mem_ctx.get("memory_enabled", False):
                        memory_access = "off"
                    elif not mem_ctx.get("allow_learning", True):
                        memory_access = "read"
                    draft = Message(
                        session_id=sid, user_id=uid, turn_seq=current_turn_seq, role="model",
                        content=final_text, meta=model_meta_payload, memory_access=memory_access,
                        parent_id=prompt_id,
                    )
                    model_msg = await write_reply(session, draft, existing_user_msg, self.regenerate_message_id)
                    if model_msg is None:
                        return SaveFailure.SUPERSEDED
                    await session.commit()

                    if (
                        not interrupted
                        and final_text
                        and mem_ctx.get("memory_enabled", False)
                        and mem_ctx.get("allow_learning", True)
                    ):
                        from app.core.jobs import enqueue_memory_task
                        # Only enqueue episode summarization — global facts are extracted
                        # inside summarization instead of calling Gemini on every turn.
                        queued = await enqueue_memory_task("maybe_summarize_episode", {
                            "user_id": str(self.user_id),
                            "session_id": str(self.session_id)
                        })
                        if queued is not True:
                            logger.warning("Episode summary background job could not be queued for session %s", self.session_id)
                    return str(model_msg.id)
            else:
                from app.db.guest_sessions import append_guest_turn, append_guest_reply, replace_latest_guest_reply
                model_turn_id = self.regenerate_message_id or str(uuid.uuid4())
                guest_model_meta = {
                    "tools": turn_executed_tools,
                    "images": turn_images,
                    "model": self.model_id,
                    "usage": turn_usage,
                    "interrupted": bool(interrupted),
                    # "stopped" = the user pressed Stop; otherwise an error cut the reply short.
                    "stop_reason": stop_reason or ("error" if interrupted else None),
                }
                if reasoning:
                    guest_model_meta["reasoning"] = reasoning
                    if reasoning_duration_ms is not None:
                        guest_model_meta["reasoning_duration_ms"] = reasoning_duration_ms
                model_turn = {
                    "id": model_turn_id,
                    "role": "model",
                    "content": final_text,
                    "metadata": guest_model_meta,
                    "created_at": datetime.now(timezone.utc).isoformat()
                }
                if replacing_reply:
                    replaced = await replace_latest_guest_reply(
                        str(self.session_id), model_turn_id, final_text, model_turn["metadata"], lease_id=self.guest_lease_id
                    )
                    return model_turn_id if replaced else SaveFailure.SUPERSEDED
                if user_message_already_persisted:
                    if not self.prompt_id:
                        return SaveFailure.SUPERSEDED
                    saved = await append_guest_reply(self.session_id, self.prompt_id, model_turn, lease_id=self.guest_lease_id)
                    return model_turn_id if saved else SaveFailure.SUPERSEDED
                else:
                    user_turn = {
                        "id": str(uuid.uuid4()),
                        "role": "user",
                        "content": user_prompt,
                        "metadata": {},
                        "created_at": datetime.now(timezone.utc).isoformat()
                    }
                    await append_guest_turn(
                        session_id=str(self.session_id),
                        user_message=user_turn,
                        model_message=model_turn,
                        create=False,
                    )
                return model_turn_id
        except Exception as save_err:
            logger.error("Could not persist the chat turn (%s)", type(save_err).__name__)
            return SaveFailure.WRITE_FAILED
