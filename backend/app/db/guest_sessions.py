"""Short-lived PostgreSQL guest chats. Only message changes renew the 48-hour TTL."""
from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone

from sqlalchemy import delete, func, select
from sqlalchemy.dialects.postgresql import insert

from app.db.database import AsyncSessionLocal
from app.db.models import GuestSession
from app.services.attachment_cleanup import queue_attachment_cleanup
from app.services.attachment_storage import attachments_from

TTL = timedelta(hours=48)


@asynccontextmanager
async def _transaction(db):
    if db is not None:
        yield db
    else:
        async with AsyncSessionLocal.begin() as session:
            yield session


def _snapshot(row):
    return {"_id": row.guest_id, **{field: getattr(row, field) for field in (
        "title", "model", "messages", "created_at", "updated_at",
        "preview_prompt_id", "preview_owns_prompt", "preview_expires_at",
    )}}


async def _live(db, session_id, *, lock=True):
    query = select(GuestSession).where(
        GuestSession.guest_id == session_id,
        GuestSession.updated_at > func.statement_timestamp() - TTL,
    )
    return await db.scalar(query.with_for_update() if lock else query)


async def get_guest_session(session_id, *, db=None, lock=False):
    async with _transaction(db) as tx:
        row = await _live(tx, session_id, lock=lock)
        return _snapshot(row) if row else None


async def _evict(db, row):
    await queue_attachment_cleanup(db, (
        item.get("storage_key") for message in row.messages
        for item in attachments_from(message.get("metadata"))
    ))
    await db.delete(row)


async def expire_guest_sessions():
    async with AsyncSessionLocal.begin() as db:
        rows = await db.scalars(select(GuestSession).where(
            GuestSession.updated_at <= func.statement_timestamp() - TTL,
        ).order_by(GuestSession.updated_at).limit(100).with_for_update(skip_locked=True))
        for row in rows:
            await _evict(db, row)


async def create_or_update_guest_session(session_id, title, messages=None, model=None, *, db=None):
    async with _transaction(db) as tx:
        now = datetime.now(timezone.utc)
        await tx.execute(insert(GuestSession).values(
            guest_id=session_id, title=title, updated_at=now,
        ).on_conflict_do_nothing())
        row = await tx.get(GuestSession, session_id, with_for_update=True)
        if row.updated_at <= now - TTL:
            await _evict(tx, row)
            await tx.flush()
            row = GuestSession(guest_id=session_id)
            tx.add(row)
        row.title = title
        row.updated_at = now
        if model:
            row.model = model
        if messages is not None:
            row.messages = messages
        await tx.flush()
        return _snapshot(row)


def guest_lease_active(snapshot):
    if not snapshot or not snapshot.get("preview_prompt_id"):
        return False
    expires = snapshot.get("preview_expires_at")
    return expires is None or expires > datetime.now(timezone.utc)


def _lease(row, lease_id, owns_prompt):
    row.preview_prompt_id = lease_id
    row.preview_owns_prompt = owns_prompt
    row.preview_expires_at = datetime.now(timezone.utc) + timedelta(minutes=5)


async def lease_existing_guest_turn(session_id, lease_id, *, db):
    row = await _live(db, session_id)
    if row:
        _lease(row, lease_id, False)
        row.updated_at = datetime.now(timezone.utc)


async def release_guest_turn(session_id, lease_id, *, db=None):
    async with _transaction(db) as tx:
        row = await _live(tx, session_id)
        if row and row.preview_prompt_id == lease_id:
            row.preview_prompt_id = row.preview_owns_prompt = row.preview_expires_at = None
            await tx.flush()


async def append_guest_turn(session_id, user_message, model_message=None, title=None, model=None,
                            create=True, *, lease_id=None, db=None):
    async with _transaction(db) as tx:
        if create:
            await tx.execute(insert(GuestSession).values(
                guest_id=session_id, updated_at=datetime.now(timezone.utc),
            ).on_conflict_do_nothing())
        row = await _live(tx, session_id)
        if not row:
            return
        row.messages = [*row.messages, user_message] + ([model_message] if model_message else [])
        row.title = title or row.title
        row.model = model or row.model
        row.updated_at = datetime.now(timezone.utc)
        if lease_id:
            _lease(row, lease_id, True)


async def append_guest_message(session_id, message, title=None, model=None, create=True, lease_id=None, *, db=None):
    await append_guest_turn(session_id, message, title=title, model=model, create=create, lease_id=lease_id, db=db)


async def truncate_guest_session_messages(session_id, message_id, *, db):
    row = await _live(db, session_id)
    if not row:
        return None
    for i, msg in enumerate(row.messages):
        if msg.get("id") == message_id:
            row.messages = row.messages[:i]
            row.updated_at = datetime.now(timezone.utc)
            break
    return _snapshot(row)


async def _matching_tail(db, session_id, message_id, roles, lease_id):
    row = await _live(db, session_id)
    if not row or not row.messages or (lease_id and row.preview_prompt_id != lease_id):
        return None
    last = row.messages[-1]
    if last.get("id") == message_id and last.get("role") in roles:
        row.updated_at = datetime.now(timezone.utc)
        return row
    return None


async def replace_latest_guest_reply(session_id, message_id, content, metadata, *, lease_id=None):
    async with AsyncSessionLocal.begin() as db:
        row = await _matching_tail(db, session_id, message_id, ("model", "assistant"), lease_id)
        if not row:
            return False
        row.messages = [*row.messages[:-1], dict(row.messages[-1], content=content, metadata=metadata)]
        return True


async def append_guest_reply(session_id, prompt_id, reply, *, lease_id=None):
    async with AsyncSessionLocal.begin() as db:
        row = await _matching_tail(db, session_id, prompt_id, ("user",), lease_id)
        if not row:
            return False
        row.messages = [*row.messages, reply]
        return True


async def discard_trailing_guest_user_message(session_id, prompt_id, *, lease_id=None, db=None):
    async with _transaction(db) as tx:
        row = await _matching_tail(tx, session_id, prompt_id, ("user",), lease_id)
        if not row:
            return False
        row.messages = row.messages[:-1]
        if not row.messages:
            await tx.delete(row)
        await tx.flush()
        return True


async def update_guest_session_title(session_id, title, expected_title=None):
    async with AsyncSessionLocal.begin() as db:
        row = await _live(db, session_id)
        if not row or row.title == title or (expected_title is not None and row.title != expected_title):
            return False
        row.title = title
        return True


async def delete_guest_session(session_id, *, db=None):
    async with _transaction(db) as tx:
        result = await tx.execute(delete(GuestSession).where(GuestSession.guest_id == session_id))
        return result.rowcount > 0
