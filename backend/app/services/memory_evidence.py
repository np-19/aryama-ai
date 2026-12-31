"""Track provenance and reconcile facts when the active conversation branch changes."""
from collections import Counter
import uuid

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import UserMemory, Message, MemorySessionEvidence
from app.services.memory_profiles import invalidate_profiles


async def record_session_evidence(
    db: AsyncSession,
    memory_id: uuid.UUID,
    session_id: uuid.UUID,
    message_ids=(),
) -> bool:
    """Insert a provenance link idempotently while keeping the outer transaction usable."""
    try:
        async with db.begin_nested():
            db.add(MemorySessionEvidence(memory_id=memory_id, session_id=session_id, message_ids=list(message_ids)))
            await db.flush()
        return True
    except IntegrityError as exc:
        original = exc.orig
        sqlstate = getattr(original, "sqlstate", None) or getattr(original, "pgcode", None)
        if sqlstate == "23505":
            if message_ids:
                evidence = await db.get(MemorySessionEvidence, (memory_id, session_id), with_for_update=True)
                evidence.message_ids = sorted(set(evidence.message_ids).union(message_ids))
            return False
        raise


def sync_active_flag(mem: UserMemory) -> None:
    """
    Fix #11: Keep is_active strictly in sync with status.
    Call this whenever status changes on a UserMemory object.
    """
    mem.is_active = (mem.status == "active")


async def refresh_branch_evidence(db, session_id):
    """Retain provenance so reselecting a branch can restore its supported facts."""
    ids = select(MemorySessionEvidence.memory_id).where(
        MemorySessionEvidence.session_id == session_id)
    facts = (await db.scalars(select(UserMemory).where(
        UserMemory.id.in_(ids), UserMemory.status.in_(("active", "inactive_branch")),
        UserMemory.is_locked.is_(False)
    ).with_for_update())).all()
    if not facts:
        return
    links = (await db.scalars(select(MemorySessionEvidence).where(
        MemorySessionEvidence.memory_id.in_([m.id for m in facts])
    ))).all()
    messages = {uuid.UUID(i) for link in links for i in link.message_ids}
    active = set((await db.scalars(select(Message.id).where(
        Message.id.in_(messages), Message.is_active.is_(True)
    ))).all())
    counts = Counter(
        link.memory_id for link in links
        if not link.message_ids or any(uuid.UUID(i) in active for i in link.message_ids)
    )
    for fact in facts:
        fact.evidence_count = counts[fact.id]
        fact.status = "active" if fact.evidence_count else "inactive_branch"
        sync_active_flag(fact)
    await invalidate_profiles(db, {f.user_id for f in facts}, {f.space_id for f in facts if f.space_id})
