import uuid
import logging
from typing import Optional
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select

from app.db.models import Session as DbSession, Message
from app.db.mongo import get_guest_session, delete_guest_session

logger = logging.getLogger("session_claims")

async def claim_guest_session(
    session_id: str,
    user_id: uuid.UUID,
    db: AsyncSession
) -> Optional[str]:
    """
    Claims an unauthenticated guest session (from MongoDB or unowned Postgres)
    and permanently binds it to the authenticated user in PostgreSQL.
    Returns the session ID string if successfully claimed, or None if not found/unclaimable.
    """
    if not session_id:
        return None

    # 1. Check MongoDB guest_sessions
    guest_doc = await get_guest_session(session_id)
    if guest_doc:
        try:
            sess_uuid = uuid.UUID(session_id)
        except Exception:
            sess_uuid = uuid.uuid4()

        # Check if already present in Postgres
        stmt = select(DbSession).where(DbSession.id == sess_uuid)
        res = await db.execute(stmt)
        existing = res.scalar_one_or_none()

        if not existing:
            new_session = DbSession(
                id=sess_uuid,
                user_id=user_id,
                title=guest_doc.get("title", "Saved Chat")
            )
            db.add(new_session)
            await db.flush()

            previous_id = None
            for m in guest_doc.get("messages", []):
                msg_id_str = m.get("id")
                try:
                    msg_uuid = uuid.UUID(msg_id_str) if msg_id_str else uuid.uuid4()
                except Exception:
                    msg_uuid = uuid.uuid4()

                db_msg = Message(
                    id=msg_uuid,
                    session_id=new_session.id,
                    parent_id=previous_id,
                    role=m.get("role", "user"),
                    content=m.get("content", ""),
                    meta=m.get("metadata", {})
                )
                db.add(db_msg)
                await db.flush()  # a message must exist before the next one points to it
                previous_id = msg_uuid
            await db.commit()
            logger.info(f"Claimed MongoDB guest session {session_id} -> Postgres session {sess_uuid} for user {user_id}")
        else:
            if existing.user_id is None or existing.user_id == user_id:
                existing.user_id = user_id
                await db.commit()
            else:
                logger.warning(f"Session {sess_uuid} is already owned by user {existing.user_id}, claim denied for {user_id}")
                return None

        # Clean up MongoDB guest session
        await delete_guest_session(session_id)
        return str(sess_uuid)

    # 2. Check Postgres for legacy unowned sessions
    try:
        sess_uuid = uuid.UUID(session_id)
        stmt = select(DbSession).where(DbSession.id == sess_uuid)
        res = await db.execute(stmt)
        existing = res.scalar_one_or_none()
        if existing:
            if existing.user_id is None or existing.user_id == user_id:
                existing.user_id = user_id
                await db.commit()
                logger.info(f"Claimed unowned Postgres session {sess_uuid} for user {user_id}")
                return str(sess_uuid)
            else:
                logger.warning(f"Postgres session {sess_uuid} is owned by user {existing.user_id}, claim denied for {user_id}")
                return None
    except ValueError:
        pass

    return None
