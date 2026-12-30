"""PostgreSQL leases prevent overlapping account turns across server processes."""

import asyncio
import logging

from sqlalchemy import delete, func, text, update

from app.db.database import AsyncSessionLocal
from app.db.models import ChatTurnLease

logger = logging.getLogger(__name__)


async def keep_turn_open(session_id, lease_id, stream):
    try:
        while True:
            await asyncio.sleep(5)
            async with AsyncSessionLocal.begin() as db:
                renewed = await db.scalar(update(ChatTurnLease).where(
                    ChatTurnLease.session_id == session_id, ChatTurnLease.lease_id == lease_id,
                    ChatTurnLease.expires_at > func.now(),
                ).values(expires_at=func.now() + text("interval '15 seconds'")).returning(ChatTurnLease.lease_id))
            if not renewed:
                break
    except Exception as error:
        logger.warning("Could not renew a chat turn lease (%s)", type(error).__name__)
    stream.deleted = True
    stream.task.cancel()


async def release_turn(session_id, lease_id):
    async with AsyncSessionLocal.begin() as db:
        await db.execute(delete(ChatTurnLease).where(
            ChatTurnLease.session_id == session_id, ChatTurnLease.lease_id == lease_id,
        ))
