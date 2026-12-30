import json as _json
import uuid
import time
import asyncio
import logging

import anyio
from datetime import datetime, timedelta, timezone as dt_timezone
from collections import defaultdict
from typing import Annotated, Optional, List
from fastapi import APIRouter, Depends, HTTPException, Query, UploadFile, File, Form, Response, Request
from fastapi.responses import FileResponse, JSONResponse, StreamingResponse
from pydantic import BaseModel
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import and_, desc, func, or_, select
from sqlalchemy.orm.attributes import flag_modified

from app.core import active_streams
from app.db.database import get_db
from app.db.chat_history import visible_chat_session
from app.db.models import Session as DbSession, Message, User, Space, Document, ChatTurnLease, GuestSessionDeletion
from app.services.session_titles import generate_and_save_session_title, track_background_title_task
from app.services.attachment_cleanup import clean_queued_attachments, queue_attachment_cleanup
from app.services.attachment_storage import attachments_from, download_url, local_attachment_path, public_attachments, public_message_meta, split_storage_key
from app.db.mongo import get_guest_session, delete_guest_session, release_guest_turn
from app.db.branches import conversation, select_version
from app.db.session_claims import claim_guest_session, guest_session_unavailable, lock_guest_session, session_uuid
from app.db.turn_leases import keep_turn_open, release_turn
from app.api.auth import get_current_user, get_current_user_optional
from app.orchestrator.agent import AgentOrchestrator
from app.services.provider_connections import available_models

from app.api import chat_search
from app.services.chat_preparation import prepare_chat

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

class SessionRenameRequest(BaseModel):
    title: str

def _serialize_session_item(session: DbSession, space_name: Optional[str]) -> dict:
    return {
        "id": str(session.id),
        "title": session.title,
        "space_name": space_name,
        "space_id": str(session.space_id) if session.space_id else None,
        "created_at": session.created_at.isoformat(),
        "updated_at": session.updated_at.isoformat(),
    }


def _encode_session_cursor(session: DbSession) -> str:
    ts = session.updated_at or session.created_at
    return f"{ts.isoformat()}|{session.id}"


def _decode_session_cursor(raw_cursor: str) -> tuple[datetime, uuid.UUID]:
    try:
        ts_part, id_part = raw_cursor.split("|", 1)
        ts = datetime.fromisoformat(ts_part)
        if ts.tzinfo is None:
            ts = ts.replace(tzinfo=dt_timezone.utc)
        return ts, uuid.UUID(id_part)
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid pagination cursor.")


@router.get("/sessions")
async def list_sessions(
    limit: Optional[int] = Query(default=None, ge=1, le=200),
    space_id: Optional[uuid.UUID] = Query(default=None),
    quick_only: bool = Query(default=False),
    current_user: Optional[User] = Depends(get_current_user_optional),
    db: AsyncSession = Depends(get_db),
    ids: Annotated[Optional[List[uuid.UUID]], Query(max_length=50)] = None,
):
    if not current_user:
        return []
    scope = visible_chat_session(current_user.id, space_id=space_id, quick_only=quick_only)
    stmt = (
        select(DbSession, Space.name)
        .outerjoin(Space, (Space.id == DbSession.space_id) & (Space.user_id == current_user.id))
        .where(scope)
        .order_by(desc(DbSession.updated_at), desc(DbSession.id))
    )
    if ids is not None:
        stmt = stmt.where(DbSession.id.in_(ids))
    if limit is not None:
        stmt = stmt.limit(limit)
    return [
        _serialize_session_item(s, space_name)
        for s, space_name in await db.execute(stmt)
    ]


@router.get("/sessions/page")
async def list_sessions_page(
    limit: int = Query(default=25, ge=1, le=100),
    cursor: Optional[str] = Query(default=None),
    space_id: Optional[uuid.UUID] = Query(default=None),
    quick_only: bool = Query(default=False),
    current_user: Optional[User] = Depends(get_current_user_optional),
    db: AsyncSession = Depends(get_db),
):
    if not current_user:
        return {"items": [], "next_cursor": None, "has_more": False}

    page_clauses = [visible_chat_session(current_user.id, space_id=space_id, quick_only=quick_only)]
    if cursor:
        cursor_ts, cursor_id = _decode_session_cursor(cursor)
        page_clauses.append(
            or_(
                DbSession.updated_at < cursor_ts,
                and_(DbSession.updated_at == cursor_ts, DbSession.id < cursor_id),
            )
        )

    stmt = (
        select(DbSession, Space.name)
        .outerjoin(Space, (Space.id == DbSession.space_id) & (Space.user_id == current_user.id))
        .where(*page_clauses)
        .order_by(desc(DbSession.updated_at), desc(DbSession.id))
        .limit(limit + 1)
    )
    rows = (await db.execute(stmt)).all()
    has_more = len(rows) > limit
    page_rows = rows[:limit]
    next_cursor = _encode_session_cursor(page_rows[-1][0]) if has_more and page_rows else None

    return {
        "items": [_serialize_session_item(s, space_name) for s, space_name in page_rows],
        "next_cursor": next_cursor,
        "has_more": has_more,
    }


@router.get("/usage")
async def get_account_usage(
    current_user: Optional[User] = Depends(get_current_user_optional),
    db: AsyncSession = Depends(get_db)
):
    """Returns cumulative token usage across all saved sessions for the authenticated user."""
    if not current_user:
        return {
            "authenticated": False,
            "input_tokens": 0,
            "output_tokens": 0,
            "cached_tokens": 0,
            "total_tokens": 0,
            "turns_count": 0,
            "sessions_count": 0,
            "estimated_turns": 0,
            "by_model": [],
        }

    stmt = (
        select(Message.session_id, Message.role, Message.content, Message.meta)
        .join(DbSession, Message.session_id == DbSession.id)
        .where(DbSession.user_id == current_user.id)
        .order_by(Message.session_id, Message.created_at.asc())
    )
    rows = (await db.execute(stmt)).fetchall()

    input_tokens = 0
    output_tokens = 0
    cached_tokens = 0
    total_tokens = 0
    turns_count = 0
    estimated_turns = 0
    sessions_seen = set()
    by_model_map = {}

    # Estimate legacy turns lacking stored meta.usage from cumulative message chars/4
    session_running_chars = defaultdict(int)
    for row in rows:
        sessions_seen.add(row.session_id)
        content_len = len(row.content or "")
        if row.role == "user":
            session_running_chars[row.session_id] += content_len
            continue
        if row.role != "model":
            continue

        meta = row.meta if isinstance(row.meta, dict) else {}
        attempts = [*meta.get("previous_attempts", []), {**meta, "content_length": content_len}]
        for attempt in attempts:
            turns_count += 1
            model_id = attempt.get("model") or "unknown"
            usage = attempt.get("usage")
            if isinstance(usage, dict) and usage.get("total_tokens") is not None:
                u_in = int(usage.get("input_tokens") or 0)
                u_out = int(usage.get("output_tokens") or 0)
                u_cached = int(usage.get("cached_tokens") or 0)
                u_tot = int(usage.get("total_tokens") or (u_in + u_out))
                is_est = bool(usage.get("estimated"))
            else:
                prior_chars = session_running_chars[row.session_id]
                attempt_chars = attempt["content_length"]
                u_in = max(1, prior_chars // 4) if prior_chars else 0
                u_out = max(1, attempt_chars // 4) if attempt_chars else 0
                u_cached = 0
                u_tot = u_in + u_out
                is_est = True

            input_tokens += u_in
            output_tokens += u_out
            cached_tokens += u_cached
            total_tokens += u_tot
            if is_est:
                estimated_turns += 1

            bucket = by_model_map.setdefault(
                model_id,
                {
                    "model": model_id,
                    "input_tokens": 0,
                    "output_tokens": 0,
                    "cached_tokens": 0,
                    "total_tokens": 0,
                    "turns_count": 0,
                    "estimated_turns": 0,
                },
            )
            bucket["input_tokens"] += u_in
            bucket["output_tokens"] += u_out
            bucket["cached_tokens"] += u_cached
            bucket["total_tokens"] += u_tot
            bucket["turns_count"] += 1
            if is_est:
                bucket["estimated_turns"] += 1

            session_running_chars[row.session_id] += attempt["content_length"]

    by_model = sorted(by_model_map.values(), key=lambda m: m["total_tokens"], reverse=True)

    return {
        "authenticated": True,
        "input_tokens": input_tokens,
        "output_tokens": output_tokens,
        "cached_tokens": cached_tokens,
        "total_tokens": total_tokens,
        "turns_count": turns_count,
        "sessions_count": len(sessions_seen),
        "estimated_turns": estimated_turns,
        "by_model": by_model,
    }

@router.get("/sessions/{session_id}")
async def get_session_history(
    session_id: str,
    current_user: Optional[User] = Depends(get_current_user_optional),
    db: AsyncSession = Depends(get_db)
):
    sid = session_uuid(session_id)
    if current_user:
        stmt = select(DbSession).where(
            (DbSession.id == sid) & (DbSession.user_id == current_user.id) &
            (visible_chat_session(current_user.id) | (DbSession.temporary_until > func.now()))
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
        # 1. Look up in MongoDB guest_sessions
        guest_doc = await get_guest_session(session_id)
        if guest_doc:
            msgs = guest_doc.get("messages", [])
            valid_messages = [
                {**m, "metadata": public_message_meta(m.get("metadata"), session_id, m.get("id"))}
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
    current_user: Optional[User] = Depends(get_current_user_optional),
    db: AsyncSession = Depends(get_db),
):
    if current_user:
        meta = await db.scalar(
            select(Message.meta).join(DbSession)
            .where(Message.session_id == session_id, Message.id == message_id,
                   Message.role == "user", DbSession.user_id == current_user.id)
        )
    else:
        if await guest_session_unavailable(db, str(session_id)):
            raise HTTPException(404, "Attachment not found")
        guest = await get_guest_session(str(session_id))
        meta = next((m.get("metadata") for m in (guest or {}).get("messages", [])
                     if m.get("id") == str(message_id) and m.get("role") == "user"), None)

    attachment = next((item for item in attachments_from(meta)
                       if item.get("id") == str(attachment_id)), None)
    if not attachment or not attachment.get("storage_key"):
        raise HTTPException(status_code=404, detail="Attachment not found")
    try:
        backend, key = split_storage_key(attachment["storage_key"])
        if backend == "r2":
            return JSONResponse({"url": await download_url(key)}, headers={"Cache-Control": "private, no-store"})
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
        select(DbSession).where((DbSession.id == sid) & (DbSession.user_id == current_user.id))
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
        DbSession.id == sid, DbSession.user_id == current_user.id,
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
    For guests: Removes session from MongoDB / Postgres.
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

        # 2. Delete the session
        message_metas = await db.scalars(select(Message.meta).where(Message.session_id == session.id))
        storage_keys = [item.get("storage_key") for meta in message_metas for item in attachments_from(meta)]
        storage_keys.extend(await db.scalars(select(Document.storage_key).where(Document.session_id == session.id)))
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
        guest = await get_guest_session(session_id)
        storage_keys = [
            item.get("storage_key") for message in (guest or {}).get("messages", [])
            for item in attachments_from(message.get("metadata"))
        ]
        legacy = await db.scalar(select(DbSession).where(
            DbSession.id == sid, DbSession.user_id.is_(None),
        ).with_for_update()) if sid else None
        if legacy:
            message_metas = await db.scalars(select(Message.meta).where(Message.session_id == sid))
            storage_keys.extend(item.get("storage_key") for meta in message_metas for item in attachments_from(meta))
            storage_keys.extend(await db.scalars(select(Document.storage_key).where(Document.session_id == sid)))
            await db.delete(legacy)
        if guest or legacy:
            expiry = datetime.now(dt_timezone.utc) + timedelta(days=2)
            await db.execute(insert(GuestSessionDeletion).values(
                guest_id=session_id, expires_at=expiry,
            ).on_conflict_do_update(index_elements=["guest_id"], set_={"expires_at": expiry}))
        queued = await queue_attachment_cleanup(db, storage_keys)
        await db.commit()
        if guest:
            await delete_guest_session(session_id)
        await clean_queued_attachments(queued)
        return {"success": True, "session_id": session_id}

GUEST_RPM_LIMIT = 10  # 10 requests per minute
GUEST_WINDOW_SECONDS = 60
_guest_request_timestamps = defaultdict(list)

def enforce_guest_rate_limit(client_ip: str) -> None:
    now = time.monotonic()
    # Periodically evict stale IPs so the map never grows unbounded.
    if len(_guest_request_timestamps) > 1024:
        stale = [ip for ip, ts in _guest_request_timestamps.items() if not ts or now - ts[-1] >= GUEST_WINDOW_SECONDS]
        for ip in stale:
            _guest_request_timestamps.pop(ip, None)
    history = _guest_request_timestamps[client_ip]
    valid = [t for t in history if now - t < GUEST_WINDOW_SECONDS]
    if valid:
        _guest_request_timestamps[client_ip] = valid
    else:
        _guest_request_timestamps.pop(client_ip, None)
    if len(valid) >= GUEST_RPM_LIMIT:
        raise HTTPException(
            status_code=429,
            detail=f"Guest rate limit reached (maximum {GUEST_RPM_LIMIT} requests/minute). Please sign in to continue chatting."
        )
    _guest_request_timestamps[client_ip].append(now)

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
    if not current_user:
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

    # 4. Resolve client timezone (form data > request header > server host local timezone)
    client_tz = timezone or request.headers.get("x-timezone")
    if not client_tz:
        try:
            client_tz = str(datetime.now().astimezone().tzinfo) or "Asia/Kolkata"
        except Exception:
            client_tz = "Asia/Kolkata"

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
        title_task: Optional[asyncio.Task] = None
        reply_chunks: List[str] = []
        reply_chars = 0
        turn_completed = False
        user_id_str = str(current_user.id) if current_user else None

        def _start_title_task(reply_preview: str) -> asyncio.Task:
            task = asyncio.create_task(
                generate_and_save_session_title(
                    session_id=chat.resolved_session_id,
                    user_id=user_id_str,
                    user_prompt=chat.raw_display_prompt,
                    assistant_reply=reply_preview,
                    expected_title=chat.initial_title,
                )
            )
            track_background_title_task(task)
            return task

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
                if chat.is_new_session:
                    ev_type = payload.get("type")
                    if ev_type == "token" and title_task is None:
                        token_text = payload.get("text") or ""
                        if token_text:
                            reply_chunks.append(token_text)
                            reply_chars += len(token_text)
                            if reply_chars >= 160:
                                title_task = _start_title_task("".join(reply_chunks))
                    elif ev_type == "error":
                        if title_task is not None and not title_task.done():
                            title_task.cancel()
                    elif ev_type == "done":
                        turn_completed = True
                        if payload.get("message_id") and not payload.get("stop_reason"):
                            if title_task is None and reply_chunks:
                                title_task = _start_title_task("".join(reply_chunks))
                            if title_task is not None:
                                try:
                                    generated_title = await asyncio.wait_for(asyncio.shield(title_task), timeout=2.5)
                                except Exception:
                                    generated_title = None
                                if generated_title:
                                    payload["title"] = generated_title
                yield f"data: {_json.dumps(payload)}\n\n"
        finally:
            if title_task is not None and not title_task.done() and not turn_completed:
                title_task.cancel()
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
