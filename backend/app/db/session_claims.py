from datetime import datetime, timezone
import logging
import uuid
from typing import Optional

from sqlalchemy import func, select, text, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import GuestSessionClaim, GuestSessionDeletion, Message, Session as DbSession
from app.db.mongo import delete_guest_session, get_guest_session, guest_lease_active

logger = logging.getLogger(__name__)


def session_uuid(value: str) -> uuid.UUID | None:
    try:
        return uuid.UUID(value)
    except ValueError:
        return None


async def lock_guest_session(db: AsyncSession, guest_id: str) -> None:
    key = str(session_uuid(guest_id) or guest_id)
    await db.execute(text("SELECT pg_advisory_xact_lock(hashtextextended(:key, 0))"), {"key": key})


async def guest_session_unavailable(db: AsyncSession, guest_id: str) -> bool:
    claimed = select(GuestSessionClaim.guest_id).where(GuestSessionClaim.guest_id == guest_id)
    deleted = select(GuestSessionDeletion.guest_id).where(
        GuestSessionDeletion.guest_id == guest_id, GuestSessionDeletion.expires_at > func.now(),
    )
    sid = session_uuid(guest_id)
    if sid:
        owned = select(DbSession.id).where(DbSession.id == sid, DbSession.user_id.is_not(None))
        return bool(await db.scalar(select(claimed.exists() | deleted.exists() | owned.exists())))
    return bool(await db.scalar(select(claimed.exists() | deleted.exists())))


def _message_timestamp(message: dict) -> datetime:
    value = message.get("created_at") or message.get("timestamp")
    if isinstance(value, str):
        try:
            value = datetime.fromisoformat(value.replace("Z", "+00:00"))
        except ValueError:
            value = None
    if isinstance(value, datetime):
        return value if value.tzinfo else value.replace(tzinfo=timezone.utc)
    return datetime.now(timezone.utc)


async def claim_guest_session(session_id: str, user_id: uuid.UUID, db: AsyncSession) -> Optional[str]:
    """Serialize guest ownership changes and persist a retryable mapping before Mongo cleanup."""
    if not session_id:
        return None

    await lock_guest_session(db, session_id)
    deleted = await db.scalar(select(GuestSessionDeletion.guest_id).where(
        GuestSessionDeletion.guest_id == session_id, GuestSessionDeletion.expires_at > func.now(),
    ))
    if deleted:
        return None

    snapshot = await get_guest_session(session_id)
    if guest_lease_active(snapshot):
        return None

    mapped = await db.get(GuestSessionClaim, session_id)
    sid = mapped.session_id if mapped else session_uuid(session_id)
    session = await db.get(DbSession, sid, with_for_update=True) if sid else None
    if session:
        if session.user_id not in (None, user_id):
            return None
        session.user_id = user_id
        await db.execute(update(Message).where(Message.session_id == sid, Message.user_id.is_(None)).values(user_id=user_id))
    elif snapshot:
        sid = sid or uuid.uuid4()
        db.add(DbSession(id=sid, user_id=user_id, title=snapshot.get("title") or "Saved Chat"))
        await db.flush()
        previous = None
        messages = snapshot.get("messages", [])
        if snapshot.get("preview_owns_prompt"):
            messages = [m for m in messages if m.get("id") != snapshot.get("preview_prompt_id")]
        for sequence, message in enumerate(messages, 1):
            message_id = session_uuid(str(message.get("id"))) or uuid.uuid4()
            db.add(Message(
                id=message_id, session_id=sid, user_id=user_id, parent_id=previous,
                turn_seq=sequence, role=message.get("role", "user"), content=message.get("content", ""),
                meta=message.get("metadata") or {}, created_at=_message_timestamp(message),
            ))
            previous = message_id
        await db.flush()
    else:
        return None

    await db.execute(insert(GuestSessionClaim).values(
        guest_id=session_id, session_id=sid,
    ).on_conflict_do_nothing())
    await db.commit()

    if snapshot:
        try:
            await delete_guest_session(session_id)
        except Exception as error:
            logger.warning("Could not remove claimed guest session (%s)", type(error).__name__)
    return str(sid)
