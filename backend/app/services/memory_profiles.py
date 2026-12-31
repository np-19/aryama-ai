"""Compiled memory profile maintenance."""
import logging
import uuid
from datetime import datetime, timezone

from sqlalchemy import select, update, desc
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import UserMemory, User, Space

logger = logging.getLogger(__name__)


async def refresh_space_profile(db: AsyncSession, user_id: uuid.UUID, space_id: uuid.UUID) -> None:
    """Rebuilds a Space's compiled_space_profile immediately after session cleanup."""
    try:
        now = datetime.now(timezone.utc)
        mems_stmt = (
            select(UserMemory)
            .where(
                (UserMemory.user_id == user_id) &
                (UserMemory.space_id == space_id) &
                (UserMemory.status == "active") &
                (UserMemory.is_active == True) &
                ((UserMemory.expires_at.is_(None)) | (UserMemory.expires_at > now))
            )
            .order_by(desc(UserMemory.is_locked), desc(UserMemory.evidence_count), desc(UserMemory.last_confirmed_at))
            .limit(30)
        )
        active_mems = (await db.execute(mems_stmt)).scalars().all()
        lines = [
            f"- {'[Pinned] ' if m.is_locked else ''}{m.fact_content}"
            for m in active_mems
        ]
        compiled = "\n".join(lines)[:2000]
        await db.execute(
            update(Space)
            .where((Space.id == space_id) & (Space.user_id == user_id))
            .values(compiled_space_profile=compiled, profile_dirty=False)
        )
    except Exception as e:
        logger.debug(f"Failed to refresh Space profile inline, marking dirty: {e}")
        await mark_profile_dirty(db, user_id, space_id)


async def invalidate_profiles(db: AsyncSession, users: set[uuid.UUID], spaces: set[uuid.UUID]) -> None:
    """Invalidate each affected profile once in the caller's transaction."""
    if users:
        await db.execute(
            update(User).where(User.id.in_(users)).values(profile_dirty=True, compiled_memory_profile="")
        )
    if spaces:
        await db.execute(
            update(Space).where(Space.id.in_(spaces)).values(
                profile_dirty=True, compiled_space_profile="", updated_at=Space.updated_at
            )
        )


async def mark_profile_dirty(db: AsyncSession, user_id: uuid.UUID, space_id: uuid.UUID | None = None) -> None:
    await invalidate_profiles(db, {user_id}, {space_id} if space_id else set())
