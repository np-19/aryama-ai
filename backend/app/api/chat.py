import json as _json
import uuid
import time
import asyncio
import logging

import anyio
from datetime import datetime, timedelta, timezone as dt_timezone
from collections import defaultdict
from typing import Optional, List
from fastapi import APIRouter, Depends, HTTPException, UploadFile, File, Form, Response, Request
from fastapi.responses import FileResponse, JSONResponse, StreamingResponse
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select
from sqlalchemy.orm.attributes import flag_modified

from app.core import active_streams
from app.db.database import get_db
from app.db.chat_history import active_session, accessible_file, visible_chat_session
from app.db.models import Session as DbSession, Message, User, Space, Document, ChatTurnLease, GuestSessionDeletion, StoredFile
from app.services.session_titles import generate_and_save_session_title, track_background_title_task
from app.services.attachment_cleanup import clean_queued_attachments, queue_attachment_cleanup
from app.services.attachment_storage import attachments_from, download_url, local_attachment_path, public_attachments, public_message_meta, split_storage_key
from app.db.guest_sessions import get_guest_session, delete_guest_session, release_guest_turn
from app.db.branches import conversation, select_version
from app.db.session_claims import claim_guest_session, guest_session_unavailable, lock_guest_session, session_uuid
from app.db.turn_leases import keep_turn_open, release_turn
from app.api.auth import get_current_user, get_current_user_optional
from app.orchestrator.agent import AgentOrchestrator
from app.services.provider_connections import available_models

from app.api import chat_search
from app.services.chat_preparation import prepare_chat
from app.api import chat_sessions
from app.api.chat_sessions import SessionRenameRequest, list_sessions, list_sessions_page, get_account_usage


router = APIRouter(prefix="/chat", tags=["chat"])
router.include_router(chat_search.router)

@router.get("/models")
async def list_models(
    request: Request,
    current_user: Optional[User] = Depends(get_current_user_optional),
    db: AsyncSession = Depends(get_db),
):
    """Returns available models configured on the server with capability flags."""
    if current_user is None and request.headers.get("authorization"):
        raise HTTPException(401, "Sign in again to load your models.")
    models = await available_models(db, current_user.id if current_user else None)
    return [m.model_dump() for m in models]

router.include_router(chat_sessions.router)

@router.get("/sessions/{session_id}")
async def get_session_history(
    session_id: str,
    current_user: Optional[User] = Depends(get_current_user_optional),
    db: AsyncSession = Depends(get_db)
):
    sid = session_uuid(session_id)
    if current_user:
        stmt = select(DbSession).where(
            DbSession.id == sid, active_session(current_user.id),
            visible_chat_session(current_user.id) | DbSession.temporary_until.isnot(None)
        )
        res = await db.execute(stmt)
        session = res.scalar_one_or_none()
        if not session:
            # Check if this is an unowned guest session and auto-claim it for current_user
            claimed_id = await claim_guest_session(session_id, current_user.id, db)
            if claimed_id:
                stmt = select(DbSession).where(
                    (DbSession.id == claimed_id) & visible_chat_session(current_user.id)
                )
                res = await db.execute(stmt)
                session = res.scalar_one_or_none()

        if not session:
            raise HTTPException(status_code=404, detail="Session not found")

        space_name = None
        if session.space_id:
            space_name = await db.scalar(select(Space.name).where(Space.id == session.space_id))

        return {
            "session": {
                "id": str(session.id),
                "title": session.title,
                "temporary_until": session.temporary_until,
                "space_id": str(session.space_id) if session.space_id else None,
                "space_name": space_name,
            },
            "messages": await conversation(db, session.id)
        }
    else:
        if await guest_session_unavailable(db, session_id):
            raise HTTPException(404, "Session not found")
        # 1. Look up in guest_sessions
        guest_doc = await get_guest_session(session_id, db=db)
        if guest_doc:
            msgs = guest_doc.get("messages", [])
            valid_messages = [
                m
                for m in msgs
                if m.get("role") in ["user", "model", "assistant"]
            ]
            if not valid_messages:
                raise HTTPException(status_code=404, detail="Session not found")

            return {
                "session": {
                    "id": str(guest_doc["_id"]),
                    "title": guest_doc.get("title", "New Chat"),
                    "model": guest_doc.get("model")
                },
                "messages": valid_messages
            }

        # 2. Fallback to PostgreSQL for legacy guest sessions
        stmt = select(DbSession).where((DbSession.id == sid) & (DbSession.user_id.is_(None)))
        res = await db.execute(stmt)
        session = res.scalar_one_or_none()
        if not session:
            raise HTTPException(status_code=404, detail="Session not found")

        space_name = None
        if session.space_id:
            space_name = await db.scalar(select(Space.name).where(Space.id == session.space_id))

        return {
            "session": {
                "id": str(session.id),
                "title": session.title,
                "space_id": str(session.space_id) if session.space_id else None,
                "space_name": space_name,
            },
            "messages": await conversation(db, session.id)
        }

@router.get("/sessions/{session_id}/messages/{message_id}/attachments/{attachment_id}")
async def open_chat_attachment(
    session_id: uuid.UUID,
    message_id: uuid.UUID,
    attachment_id: uuid.UUID,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    row = (await db.execute(
        select(Message.meta, DbSession.temporary_until).join(DbSession)
        .where(Message.session_id == session_id, Message.id == message_id,
               Message.role == "user", active_session(current_user.id))
    )).one_or_none()
    if not row:
        raise HTTPException(404, "Attachment not found")
    meta, expires_at = row

    attachment = next((item for item in attachments_from(meta)
                       if item.get("id") == str(attachment_id)), None)
    if not attachment or attachment.get("deleted") or not attachment.get("storage_key"):
        raise HTTPException(status_code=404, detail="Attachment not found")
    if attachment.get("linked_file"):
        linked = (await db.execute(
            select(StoredFile.id, DbSession.temporary_until)
            .outerjoin(DbSession, DbSession.id == StoredFile.session_id)
            .where(StoredFile.storage_key == attachment["storage_key"], accessible_file(current_user.id))
        )).one_or_none()
        if not linked:
            raise HTTPException(404, "Attachment not found")
        if linked.temporary_until:
            expires_at = min(expires_at, linked.temporary_until) if expires_at else linked.temporary_until
    try:
        backend, key = split_storage_key(attachment["storage_key"])
        if backend == "s3":
            return JSONResponse({"url": await download_url(key, expires_at)}, headers={"Cache-Control": "private, no-store"})
        path = local_attachment_path(key)
        if not await asyncio.to_thread(path.is_file):
            raise FileNotFoundError
    except FileNotFoundError:
        raise HTTPException(status_code=404, detail="Attachment not found") from None
    preview = attachment.get("preview_content_type")
    return FileResponse(path, media_type=preview or "application/octet-stream",
                        filename=None if preview else attachment["filename"],
                        headers={"Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff"})


@router.patch("/sessions/{session_id}")
async def rename_session(
    session_id: str,
    req: SessionRenameRequest,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db)
):
    clean_title = (req.title or "").strip()[:255]
    if not clean_title:
        raise HTTPException(status_code=400, detail="Session title cannot be empty")
    try:
        sid = uuid.UUID(str(session_id))
    except ValueError:
        raise HTTPException(status_code=400, detail="Invalid session ID")

    res = await db.execute(
        select(DbSession).where(DbSession.id == sid, active_session(current_user.id))
    )
    session = res.scalar_one_or_none()
    if not session:
        raise HTTPException(status_code=404, detail="Session not found")

    session.title = clean_title
    await db.commit()
    await db.refresh(session)
    return {"id": str(session.id), "title": session.title}


@router.post("/sessions/{session_id}/versions/{message_id}")
async def show_version(
    session_id: str,
    message_id: str,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db)
):
    """Switch the chat to the branch this version of a prompt or reply is on."""
    try:
        sid, mid = uuid.UUID(session_id), uuid.UUID(message_id)
    except ValueError:
        raise HTTPException(status_code=400, detail="Invalid ID")
    session = await db.scalar(select(DbSession).where(
        DbSession.id == sid, active_session(current_user.id),
    ).with_for_update())
    message = session and await db.scalar(select(Message).where((Message.id == mid) & (Message.session_id == sid)))
    if not message:
        raise HTTPException(status_code=404, detail="This version no longer exists.")
    lease = await db.get(ChatTurnLease, sid)
    if active_streams.is_streaming(session_id) or (lease and lease.expires_at > datetime.now(dt_timezone.utc)):
        raise HTTPException(status_code=409, detail="Wait for the reply to finish, then switch versions.")
    await select_version(db, session, message)
    # Looking at another version isn't activity: the chat keeps its place in the list
    # (without this, changing any column bumps updated_at).
    flag_modified(session, "updated_at")
    await db.commit()
    return {"messages": await conversation(db, sid)}


@router.delete("/sessions/{session_id}")
async def delete_session(
    session_id: str,
    current_user: Optional[User] = Depends(get_current_user_optional),
    db: AsyncSession = Depends(get_db)
):
    """
    Deletes a conversation session.
    For authenticated users: Performs full Git-style memory lineage rollback
    (restoring any superseded parent memories) before deleting the session.
    For guests: Removes session from PostgreSQL.
    """
    sid = session_uuid(session_id)
    if current_user:
        stmt = select(DbSession).where(DbSession.id == sid, DbSession.user_id == current_user.id).with_for_update()
        res = await db.execute(stmt)
        session = res.scalar_one_or_none()
        if not session:
            raise HTTPException(status_code=404, detail="Session not found")

        # Stop a reply still being generated for this chat; it saves nothing.
        active_streams.cancel_for_deleted_session(session_id)

        # 1. Safe Multi-Session Provenance Cleanup: remove this session's evidence links & unshared auto-memories
        from app.services.memory_service import cleanup_session_memories
        from app.services.space_progress import rollback_progress_for_session
        cleanup_result = await cleanup_session_memories(
            session_id=session_id,
            user_id=str(current_user.id),
            db=db,
            space_id=session.space_id,
        )
        progress_cleanup = await rollback_progress_for_session(db, current_user.id, session.id)
        cleanup_result["deleted_progress"] = progress_cleanup["deleted_progress"]
        cleanup_result["reverted_progress"] = progress_cleanup["reverted_progress"]

        # 2. Delete the session and clean up only files owned by this session
        storage_keys = list(await db.scalars(select(StoredFile.storage_key).where(StoredFile.session_id == session.id)))
        storage_keys.extend(await db.scalars(select(Document.storage_key).where(
            Document.session_id == session.id, Document.storage_key.isnot(None),
        )))
        await db.delete(session)
        queued = await queue_attachment_cleanup(db, storage_keys)
        await db.commit()
        await clean_queued_attachments(queued)

        return {
            "success": True,
            "session_id": session_id,
            "cleanup": cleanup_result,
            "rollback": cleanup_result  # Keep backward compatibility key for client responses
        }
    else:
        await lock_guest_session(db, session_id)
        if await guest_session_unavailable(db, session_id):
            return {"success": True, "session_id": session_id}
        active_streams.cancel_for_deleted_session(session_id)
        guest = await get_guest_session(session_id, db=db, lock=True)
        legacy = await db.scalar(select(DbSession).where(
            DbSession.id == sid, DbSession.user_id.is_(None),
        ).with_for_update()) if sid else None
        if legacy:
            await db.delete(legacy)
        if guest or legacy:
            expiry = datetime.now(dt_timezone.utc) + timedelta(days=2)
            await db.execute(insert(GuestSessionDeletion).values(
                guest_id=session_id, expires_at=expiry,
            ).on_conflict_do_update(index_elements=["guest_id"], set_={"expires_at": expiry}))
        if guest:
            await delete_guest_session(session_id, db=db)
        await db.commit()
        return {"success": True, "session_id": session_id}

GUEST_RPM_LIMIT = 10  # 10 requests per minute
GUEST_WINDOW_SECONDS = 60


class _SlidingWindowRateLimiter:
    """In-memory per-key sliding-window rate limiter with periodic stale-key eviction."""

    def __init__(self, limit: int, window_seconds: int, max_keys: int = 1024):
        self._limit = limit
        self._window_seconds = window_seconds
        self._max_keys = max_keys
        self._timestamps: defaultdict[str, list[float]] = defaultdict(list)

    def check_and_record(self, key: str) -> None:
        now = time.monotonic()
        if len(self._timestamps) > self._max_keys:
            stale = [
                k for k, ts in self._timestamps.items()
                if not ts or now - ts[-1] >= self._window_seconds
            ]
            for k in stale:
                self._timestamps.pop(k, None)
        history = self._timestamps[key]
        valid = [t for t in history if now - t < self._window_seconds]
        if valid:
            self._timestamps[key] = valid
        else:
            self._timestamps.pop(key, None)
        if len(valid) >= self._limit:
            raise HTTPException(
                status_code=429,
                detail=f"Guest rate limit reached (maximum {self._limit} requests/minute). Please sign in to continue chatting.",
            )
        self._timestamps[key].append(now)


_guest_rate_limiter = _SlidingWindowRateLimiter(GUEST_RPM_LIMIT, GUEST_WINDOW_SECONDS)


def enforce_guest_rate_limit(client_ip: str) -> None:
    _guest_rate_limiter.check_and_record(client_ip)


def _resolve_client_timezone(timezone_form: Optional[str], request: Request) -> str:
    client_tz = timezone_form or request.headers.get("x-timezone")
    if client_tz:
        return client_tz
    try:
        return str(datetime.now().astimezone().tzinfo) or "Asia/Kolkata"
    except Exception:
        return "Asia/Kolkata"


class _SessionTitleTracker:
    """Tracks streamed tokens on a new session to launch and await background title generation."""

    def __init__(
        self,
        *,
        enabled: bool,
        session_id: str,
        user_id: Optional[str],
        user_prompt: str,
        expected_title: str,
    ):
        self.enabled = enabled
        self._session_id = session_id
        self._user_id = user_id
        self._user_prompt = user_prompt
        self._expected_title = expected_title
        self._task: Optional[asyncio.Task] = None
        self._reply_chunks: List[str] = []
        self._reply_chars = 0
        self.completed = False

    def _start(self, reply_preview: str) -> asyncio.Task:
        task = asyncio.create_task(
            generate_and_save_session_title(
                session_id=self._session_id,
                user_id=self._user_id,
                user_prompt=self._user_prompt,
                assistant_reply=reply_preview,
                expected_title=self._expected_title,
            )
        )
        track_background_title_task(task)
        return task

    async def observe_event(self, payload: dict) -> None:
        if not self.enabled:
            return
        ev_type = payload.get("type")
        if ev_type == "token" and self._task is None:
            token_text = payload.get("text") or ""
            if token_text:
                self._reply_chunks.append(token_text)
                self._reply_chars += len(token_text)
                if self._reply_chars >= 160:
                    self._task = self._start("".join(self._reply_chunks))
        elif ev_type == "error":
            self.cancel_if_incomplete()
        elif ev_type == "done":
            self.completed = True
            if payload.get("message_id") and not payload.get("stop_reason"):
                if self._task is None and self._reply_chunks:
                    self._task = self._start("".join(self._reply_chunks))
                if self._task is not None:
                    try:
                        generated_title = await asyncio.wait_for(asyncio.shield(self._task), timeout=2.5)
                    except Exception:
                        generated_title = None
                    if generated_title:
                        payload["title"] = generated_title

    def cancel_if_incomplete(self) -> None:
        if self._task is not None and not self._task.done() and not self.completed:
            self._task.cancel()


@router.post("/stream")
async def chat_stream(
    request: Request,
    prompt: str = Form(...),
    temporary_memory: bool = Form(False),
    session_id: Optional[str] = Form(None),
    space_id: Optional[str] = Form(None),
    model: Optional[str] = Form(None),
    thinking: Optional[str] = Form(None),
    image: Optional[UploadFile] = File(None),
    images: Optional[List[UploadFile]] = File(None),
    file: Optional[UploadFile] = File(None),
    files: Optional[List[UploadFile]] = File(None),
    existing_file_ids: Optional[List[str]] = Form(None),
    timezone: Optional[str] = Form(None),
    truncate_from_message_id: Optional[str] = Form(None),
    skip_save_user_message: Optional[bool] = Form(False),
    is_retry: Optional[bool] = Form(False),
    current_user: Optional[User] = Depends(get_current_user_optional),
    db: AsyncSession = Depends(get_db),
    response: Response = None
):
    if current_user is None and request.headers.get("authorization"):
        raise HTTPException(401, "Sign in again to use your selected model.")

    # Guardrails for Unauthenticated / Guest Users
    has_existing_ids = isinstance(existing_file_ids, list) and any(existing_file_ids)
    if not current_user:
        if any([image, images, file, files, has_existing_ids]):
            raise HTTPException(status_code=401, detail="Sign in to upload or attach files.")
        # 1. IP Rate Limiting
        client_ip = request.headers.get("x-forwarded-for") or (request.client.host if request.client else "unknown")
        enforce_guest_rate_limit(client_ip)

        # 2. Prompt Length Limit
        if len(prompt) > 3000:
            raise HTTPException(
                status_code=400,
                detail="Guest prompts are limited to 3,000 characters. Please sign in to send larger prompts."
            )

    chat = await prepare_chat(
        db, current_user, prompt=prompt, session_id=session_id, space_id=space_id, model=model,
        thinking=thinking, temporary_memory=temporary_memory, truncate_from_message_id=truncate_from_message_id,
        skip_save_user_message=skip_save_user_message, is_retry=is_retry,
        raw_images=[*(images or []), *([image] if image else [])],
        raw_files=[*(files or []), *([file] if file else [])],
        existing_file_ids=existing_file_ids if isinstance(existing_file_ids, list) else [],
    )
    image_items_for_llm = chat.image_items if chat.supports_vision else []
    image_bytes = image_items_for_llm[0]["bytes"] if image_items_for_llm else None
    image_mime = image_items_for_llm[0]["mime_type"] if image_items_for_llm else None
    attachment_metas = [item for item in chat.all_user_att_metas if item.get("is_image")]
    attachment_meta = attachment_metas[0] if attachment_metas else None
    visible_attachments = public_attachments({"attachments": chat.all_user_att_metas}, chat.resolved_session_id, chat.saved_user_msg_id)

    # Set session ID header for frontend to store
    if response:
        response.headers["X-Session-ID"] = chat.resolved_session_id

    client_tz = _resolve_client_timezone(timezone, request)

    # 5. Initialize orchestrator and return SSE streaming response
    orchestrator = AgentOrchestrator(
        db=db,
        session_id=chat.resolved_session_id,
        user_id=str(current_user.id) if current_user else None,
        space_id=chat.resolved_space_id,
        model_id=chat.model,
        thinking=chat.thinking,
        provider=chat.provider,
        model_spec=chat.model_spec,
        client_timezone=client_tz,
        prompt_id=chat.saved_user_msg_id,
        memory_excluded=bool(current_user and chat.memory_excluded),
        edited_message_id=chat.restore_prompt_id,
        regenerate_message_id=chat.regenerate_message_id,
        request_id=getattr(request.state, "request_id", None),
    )

    orchestrator.history_summary = chat.history_summary

    async def event_generator():
        # Deleting this chat cancels the reply (see delete_session).
        stream = active_streams.register(chat.resolved_session_id)
        orchestrator.active_stream = stream
        lease_task = None
        if current_user:
            orchestrator.turn_persistence.lease_id = chat.lease_id
            lease_task = asyncio.create_task(keep_turn_open(uuid.UUID(chat.resolved_session_id), chat.lease_id, stream))
        else:
            orchestrator.turn_persistence.guest_lease_id = str(chat.lease_id)
        title_tracker = _SessionTitleTracker(
            enabled=chat.is_new_session,
            session_id=chat.resolved_session_id,
            user_id=str(current_user.id) if current_user else None,
            user_prompt=getattr(chat, "raw_display_prompt", ""),
            expected_title=getattr(chat, "initial_title", ""),
        )

        events = None
        try:
            yield f"data: {_json.dumps({'type': 'session_init', 'session_id': chat.resolved_session_id, 'user_message_id': chat.saved_user_msg_id, 'attachments': visible_attachments, 'preferences': chat.remembered_preferences})}\n\n"
            events = orchestrator.run_stream(
                user_prompt=chat.prompt,
                chat_history=chat.history,
                image_bytes=image_bytes,
                image_mime=image_mime,
                image_attachments=image_items_for_llm,
                image_attachment_meta=attachment_meta,
                image_attachment_metas=attachment_metas,
                user_message_already_persisted=True,
                # Stop before any text undoes a new message, never one being regenerated.
                undo_on_stop=not skip_save_user_message,
            )
            async for payload in events:
                await title_tracker.observe_event(payload)
                yield f"data: {_json.dumps(payload)}\n\n"
        finally:
            title_tracker.cancel_if_incomplete()
            # Closing while sending an SSE frame leaves run_stream suspended.
            # Finish the turn while it still owns the lease.
            with anyio.CancelScope(shield=True):
                try:
                    if events is not None:
                        await events.aclose()
                    elif not skip_save_user_message:
                        await orchestrator.turn_persistence.discard_unanswered_prompt()
                finally:
                    active_streams.unregister(stream)
                    try:
                        if lease_task is not None:
                            lease_task.cancel()
                            await asyncio.gather(lease_task, return_exceptions=True)
                            await release_turn(uuid.UUID(chat.resolved_session_id), chat.lease_id)
                        else:
                            await release_guest_turn(chat.resolved_session_id, str(chat.lease_id))
                    except Exception as error:
                        logging.getLogger(__name__).warning("Could not release turn lease (%s)", type(error).__name__)

    return StreamingResponse(
        event_generator(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
            "X-Session-ID": chat.resolved_session_id
        }
    )
