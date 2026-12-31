import hashlib
from app.services.hybrid_search import topic_query
import logging
import uuid
from datetime import datetime, timezone
from typing import Optional, List
from sqlalchemy import select, func
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import UserMemory, MemoryTombstone


logger = logging.getLogger("memory_service")

def fact_hash(text: str) -> str:
    """Tombstone key for a fact: SHA-256 of the trimmed, lowercased text. The text itself is not kept."""
    return "sha256:" + hashlib.sha256(text.strip().lower().encode("utf-8")).hexdigest()


async def is_tombstoned(
    db: AsyncSession,
    user_id: uuid.UUID,
    fact_emb: Optional[List[float]],
    space_id: Optional[uuid.UUID] = None,
    fact_text: Optional[str] = None
) -> bool:
    """
    Checks whether a fact matches any active tombstone for this user.

    Ordinary deletion is scope-strict. Forget across chats applies to every scope.

    Fix #10: Expired tombstones are ignored.
    """
    try:
        now = datetime.now(timezone.utc)
        # Scope-strict filter: only tombstones that match the target scope exactly.
        if space_id:
            scope_filter = (MemoryTombstone.space_id == space_id)
        else:
            scope_filter = MemoryTombstone.space_id.is_(None)

        # Also exclude expired tombstones
        active_tombstone_filter = (
            (MemoryTombstone.user_id == user_id) &
            (scope_filter | MemoryTombstone.all_scopes.is_(True)) &
            (
                (MemoryTombstone.expires_at.is_(None)) |
                (MemoryTombstone.expires_at > now)
            )
        )

        if fact_text and fact_text.strip():
            clean_pat = fact_text.strip().lower()
            # Hash match; plain-text rows from before hashing still match too.
            exact_stmt = (
                select(MemoryTombstone.id)
                .where(
                    active_tombstone_filter &
                    (
                        (MemoryTombstone.fact_pattern == fact_hash(clean_pat)) |
                        (func.lower(MemoryTombstone.fact_pattern) == clean_pat)
                    )
                )
                .limit(1)
            )
            if (await db.execute(exact_stmt)).scalar_one_or_none() is not None:
                return True

        if not fact_emb:
            return False

        stmt = (
            select(MemoryTombstone.id)
            .where(
                active_tombstone_filter &
                (MemoryTombstone.embedding.isnot(None)) &
                (MemoryTombstone.embedding.cosine_distance(fact_emb) < 0.22)
            )
            .limit(1)
        )
        res = await db.execute(stmt)
        return res.scalar_one_or_none() is not None
    except Exception as e:
        logger.warning("Memory suppression check failed (%s)", type(e).__name__)
        raise

async def _find_similar_memories(
    db: AsyncSession,
    uid: uuid.UUID,
    sp_id: Optional[uuid.UUID],
    clean_fact: str,
    category: str,
    fact_emb: Optional[List[float]],
    now: datetime,
    exclude_id: Optional[uuid.UUID] = None,
) -> List[UserMemory]:
    scope_clause = (UserMemory.space_id == sp_id) if sp_id else UserMemory.space_id.is_(None)
    active = select(UserMemory).where(
        UserMemory.user_id == uid,
        scope_clause,
        UserMemory.status == "active",
        UserMemory.is_active.is_(True),
        (UserMemory.expires_at.is_(None)) | (UserMemory.expires_at > now),
    )
    if exclude_id is not None:
        active = active.where(UserMemory.id != exclude_id)

    exact = await db.scalar(active.where(func.lower(func.trim(UserMemory.fact_content)) == clean_fact.lower()).limit(1))
    if exact:
        return [exact]
    similar: List[UserMemory] = []
    if fact_emb is not None:
        distance = UserMemory.embedding.cosine_distance(fact_emb)
        stmt = active.where(UserMemory.embedding.isnot(None), distance < 0.28).order_by(distance).limit(3)
        similar = list((await db.execute(stmt)).scalars().all())

    if (sp_id and category == "project") or fact_emb is None:
        query = topic_query(clean_fact)
        if query is not None:
            stmt = active.where(
                UserMemory.category == category,
                UserMemory.search_vector.op("@@")(query),
            ).order_by(
                func.ts_rank_cd(UserMemory.search_vector, query).desc(),
                UserMemory.updated_at.desc(),
            ).limit(2)
            for match in (await db.execute(stmt)).scalars():
                if match not in similar:
                    similar.append(match)
    return similar
