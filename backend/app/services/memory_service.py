import logging
import uuid
from datetime import datetime, timezone, timedelta
from typing import Optional, List, Dict, Any, Union
from sqlalchemy import select, update, delete, func, or_
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import (
    UserMemory, Message, Session,
    MemorySessionEvidence,
    MemoryTombstone,
    MemoryConflict,
    EpisodeSummary,
    SessionSummary,
    User,
    Space
)
from app.core.embeddings import get_embedding
from app.orchestrator.arbiter import arbitrate_fact_relations_batch

from app.services.memory_matching import fact_hash, is_tombstoned, _find_similar_memories
from app.services.memory_evidence import record_session_evidence, sync_active_flag


def _to_uuid(val: Optional[Union[str, uuid.UUID]]) -> Optional[uuid.UUID]:
    if val is None:
        return None
    if isinstance(val, uuid.UUID):
        return val
    try:
        return uuid.UUID(str(val))
    except ValueError:
        return None

logger = logging.getLogger("memory_service")

# Default tombstone lifetime: 365 days. After this, the user can re-learn the fact.
TOMBSTONE_TTL_DAYS = 365


async def _bump_duplicate(
    db: AsyncSession,
    dup_mem: UserMemory,
    uid: uuid.UUID,
    sp_id: Optional[uuid.UUID],
    sid: Optional[uuid.UUID],
    now: datetime,
    expires_at: Optional[datetime],
    is_locked: bool = False,
    message_ids=(),
) -> Dict[str, Any]:
    dup_mem.last_confirmed_at = now
    if is_locked:
        dup_mem.is_locked = True
        dup_mem.source_type = "explicit"
    # Inference cannot shorten a permanent fact or extend temporary consent.
    if is_locked and expires_at is not None:
        dup_mem.expires_at = expires_at
    if not sid or await record_session_evidence(db, dup_mem.id, sid, message_ids):
        dup_mem.evidence_count += 1
    return {
        "status": "DUPLICATE_BUMPED",
        "memory_id": str(dup_mem.id),
        "fact": dup_mem.fact_content,
        "category": dup_mem.category,
        "evidence_count": dup_mem.evidence_count,
    }


async def _request_arbitration(neighbors, space_id, fact, category):
    return await arbitrate_fact_relations_batch(
        neighbors, fact, new_category=category, new_scope="space" if space_id else "global",
    )


def _neighbor_inputs(memories):
    return [{"fact": m.fact_content, "category": m.category, "scope": "space" if m.space_id else "global"}
            for m in memories]


async def _arbitrate_neighbors(
    db: AsyncSession,
    similar_mems: List[UserMemory],
    uid: uuid.UUID,
    sp_id: Optional[uuid.UUID],
    sid: Optional[uuid.UUID],
    clean_fact: str,
    category: str,
    is_locked: bool,
    decisions=None,
):
    if not similar_mems:
        return None, [], []
    if decisions is None:
        decisions = await _request_arbitration(_neighbor_inputs(similar_mems), sp_id, clean_fact, category)
    dup_mem, to_supersede, conflicts = None, [], []
    for old_mem, decision in zip(similar_mems, decisions):
        if decision == "DUPLICATE":
            return old_mem, [], []
    for old_mem, decision in zip(similar_mems, decisions):
        if decision == "REPLACE" and not (old_mem.is_locked and not is_locked):
            to_supersede.append(old_mem)
        elif decision in ("REPLACE", "UNCERTAIN"):
            conflict = MemoryConflict(
                user_id=uid,
                existing_memory_id=old_mem.id,
                proposed_fact=clean_fact,
                proposed_category=category,
                proposed_space_id=sp_id,
                source_session_id=sid,
                status="pending",
            )
            db.add(conflict)
            conflicts.append(conflict)
    return dup_mem, to_supersede, conflicts


async def save_fact_fast(
    db: AsyncSession,
    user_id: Union[str, uuid.UUID],
    fact: str,
    category: str = "preference",
    space_id: Optional[Union[str, uuid.UUID]] = None,
    session_id: Optional[Union[str, uuid.UUID]] = None,
    source_type: str = "inferred",
    is_locked: bool = False,
    ttl_days: Optional[int] = None,
    message_ids=(),
) -> Dict[str, Any]:
    """Hot-path memory save with ZERO external embedding or LLM calls."""
    uid = _to_uuid(user_id)
    if not uid or not fact or not fact.strip():
        return {"status": "INVALID_INPUT", "error": "Valid user_id and non-empty fact required"}

    sp_id = _to_uuid(space_id)
    if space_id is not None:
        if sp_id is None:
            return {"status": "INVALID_SCOPE", "error": "Invalid space_id"}
        owned = (await db.execute(select(Space.id).where((Space.id == sp_id) & (Space.user_id == uid)))).scalar_one_or_none()
        if owned is None:
            return {"status": "INVALID_SCOPE", "error": "Space not found"}

    sid = _to_uuid(session_id)
    clean_fact = fact.strip()
    now = datetime.now(timezone.utc)
    expires_at = now + timedelta(days=ttl_days) if (ttl_days and ttl_days > 0) else None
    if source_type != "explicit" and await is_tombstoned(db, uid, None, space_id=sp_id, fact_text=clean_fact):
        return {"status": "SKIPPED_TOMBSTONE"}

    new_mem = UserMemory(
        user_id=uid, space_id=sp_id, fact_content=clean_fact, category=category,
        status="pending", source_type=source_type, is_locked=is_locked, is_active=False,
        evidence_count=1, last_confirmed_at=now, expires_at=expires_at, embedding=None,
        source_session_id=sid,
    )
    db.add(new_mem)
    await db.flush()
    if sid:
        await record_session_evidence(db, new_mem.id, sid, message_ids)
    return {
        "status": "PENDING", "memory_id": str(new_mem.id), "fact": clean_fact,
        "category": category, "space_id": str(sp_id) if sp_id else None,
        "source_session_id": str(sid) if sid else None, "decision": "NEW",
    }


async def reconcile_saved_memory(
    db: AsyncSession, user_id: Union[str, uuid.UUID], memory_id: Union[str, uuid.UUID],
    session_id: Optional[Union[str, uuid.UUID]] = None, source_type: str = "inferred",
    *, release_remote: bool = False, _embedding=None, _decision=None,
) -> Dict[str, Any]:
    """Background worker reconciliation: embed, tombstone check, and single-call arbitration."""
    uid, mid, sid = _to_uuid(user_id), _to_uuid(memory_id), _to_uuid(session_id)
    if not uid or not mid:
        return {"status": "INVALID_INPUT"}

    # Serialize this user's decisions. The row itself is the durable job.
    user = await db.scalar(select(User).where(User.id == uid).with_for_update())
    mem = await db.scalar(select(UserMemory).where(
        UserMemory.id == mid, UserMemory.user_id == uid, UserMemory.status == "pending"
    ).with_for_update())
    if not mem or not user:
        return {"status": "NOT_FOUND"}
    sid, source_type = mem.source_session_id, mem.source_type
    if not user.memory_enabled or (source_type != "explicit" and not user.memory_learning):
        return {"status": "PAUSED"}
    evidence = await db.get(MemorySessionEvidence, (mid, sid)) if sid else None
    message_ids = evidence.message_ids if evidence else []
    if sid:
        chat = await db.get(Session, sid)
        space = await db.get(Space, chat.space_id) if chat and chat.space_id else None
        if not chat or chat.user_id != uid or chat.memory_excluded or (space and (
            space.memory_mode == "off" or (not mem.space_id and (
                space.memory_mode == "space" or not user.memory_share
            ))
        )):
            await db.delete(mem)
            return {"status": "DISCARDED"}
        if message_ids and not await db.scalar(select(Message.id).where(
            Message.session_id == sid, Message.id.in_([uuid.UUID(i) for i in message_ids]),
            Message.is_active.is_(True)).limit(1)):
            await db.delete(mem)
            return {"status": "DISCARDED"}
    now = datetime.now(timezone.utc)
    if mem.expires_at and mem.expires_at <= now:
        await db.delete(mem)
        return {"status": "EXPIRED"}
    clean_fact, sp_id = (mem.fact_content or "").strip(), mem.space_id
    if mem.embedding is None:
        if release_remote and _embedding is None:
            await db.rollback()
            vector = await get_embedding(clean_fact)
            return await reconcile_saved_memory(db, uid, mid, release_remote=True, _embedding=(clean_fact, vector))
        if release_remote and _embedding[0] != clean_fact:
            return {"status": "PAUSED"}
        mem.embedding = _embedding[1] if release_remote else await get_embedding(clean_fact)

    if source_type != "explicit" and await is_tombstoned(db, uid, mem.embedding, space_id=sp_id, fact_text=clean_fact):
        await db.delete(mem)
        return {"status": "SKIPPED_TOMBSTONE", "memory_id": str(mid)}

    if mem.embedding is None and source_type != "explicit" and await db.scalar(
        select(MemoryTombstone.id).where(MemoryTombstone.user_id == uid,
            (MemoryTombstone.space_id == sp_id) | MemoryTombstone.all_scopes.is_(True),
            MemoryTombstone.embedding.isnot(None),
            MemoryTombstone.expires_at.is_(None) | (MemoryTombstone.expires_at > now)).limit(1)
    ):
        return {"status": "PAUSED"}
    similar = await _find_similar_memories(db, uid, sp_id, clean_fact, mem.category, mem.embedding, now, exclude_id=mid)
    decisions = None
    if release_remote and (similar or _decision is not None):
        inputs = _neighbor_inputs(similar)
        signature = (clean_fact, mem.category, sp_id, sid, source_type, mem.is_locked,
                     [(m.id, m.is_locked) for m in similar], inputs)
        if _decision is None:
            await db.rollback()
            decisions = await _request_arbitration(inputs, sp_id, clean_fact, signature[1])
            return await reconcile_saved_memory(
                db, uid, mid, release_remote=True, _embedding=_embedding, _decision=(signature, decisions),
            )
        if _decision[0] != signature:
            return {"status": "PAUSED"}
        decisions = _decision[1]
    dup_mem, to_supersede, conflicts = await _arbitrate_neighbors(
        db, similar, uid, sp_id, sid, clean_fact, mem.category, mem.is_locked, decisions
    )
    if conflicts:
        mem.status = "superseded"
        sync_active_flag(mem)
        await db.flush()
        return {"status": "CONFLICT_PENDING", "conflict_id": str(conflicts[0].id)}
    if dup_mem:
        await db.delete(mem)
        return await _bump_duplicate(db, dup_mem, uid, sp_id, sid, now, mem.expires_at, mem.is_locked, message_ids)

    superseded_ids = []
    for old_mem in to_supersede:
        old_mem.status = "superseded"
        sync_active_flag(old_mem)
        old_mem.superseded_by_id = mem.id
        superseded_ids.append(str(old_mem.id))
    mem.status = "active"
    sync_active_flag(mem)
    return {"status": "RECONCILED", "memory_id": str(mid), "superseded_memories": superseded_ids}


async def save_fact_with_arbitration(
    db: AsyncSession,
    user_id: Union[str, uuid.UUID],
    fact: str,
    category: str = "preference",
    space_id: Optional[Union[str, uuid.UUID]] = None,
    session_id: Optional[Union[str, uuid.UUID]] = None,
    source_type: str = "inferred",
    is_locked: bool = False,
    ttl_days: Optional[int] = None,
    fact_emb: Optional[List[float]] = None,
    message_ids=()
) -> Dict[str, Any]:
    """
    Core persistence & arbitration method for Nexus Memory v2.

    Compare up to three semantic neighbors plus two matching Space project facts.
    Only exact text duplicates bypass the relationship check.
    """
    uid = _to_uuid(user_id)
    if not uid or not fact or not fact.strip():
        return {"status": "INVALID_INPUT", "error": "Valid user_id and non-empty fact required"}

    sp_id = _to_uuid(space_id)
    if space_id is not None:
        if sp_id is None:
            return {"status": "INVALID_SCOPE", "error": "Invalid space_id"}
        owned_space_id = (
            await db.execute(
                select(Space.id).where((Space.id == sp_id) & (Space.user_id == uid))
            )
        ).scalar_one_or_none()
        if owned_space_id is None:
            return {"status": "INVALID_SCOPE", "error": "Space not found"}
    sid = _to_uuid(session_id)
    clean_fact = fact.strip()

    # 1. Generate embedding if not supplied
    if not fact_emb:
        fact_emb = await get_embedding(clean_fact)

    # 2. Check tombstones (skip if previously deleted by user, unless user is explicitly adding it)
    if source_type != "explicit":
        if await is_tombstoned(db, uid, fact_emb, space_id=sp_id, fact_text=clean_fact):
            logger.info("Suppressed deleted fact")
            return {"status": "SKIPPED_TOMBSTONE", "fact": clean_fact}

    # 3. Compute expiration
    now = datetime.now(timezone.utc)
    expires_at = now + timedelta(days=ttl_days) if (ttl_days and ttl_days > 0) else None

    # 4. Search & arbitrate similar active memories in one batched call
    similar_mems = await _find_similar_memories(db, uid, sp_id, clean_fact, category, fact_emb, now)
    dup_mem, to_supersede, created_conflicts = await _arbitrate_neighbors(
        db, similar_mems, uid, sp_id, sid, clean_fact, category, is_locked
    )

    if created_conflicts:
        await db.flush()
        return {
            "status": "CONFLICT_PENDING",
            "conflict_id": str(created_conflicts[0].id),
            "fact": clean_fact,
            "category": category,
            "space_id": str(sp_id) if sp_id else None,
        }

    if dup_mem:
        return await _bump_duplicate(db, dup_mem, uid, sp_id, sid, now, expires_at, is_locked, message_ids)

    # 6. Insert new active memory
    new_mem = UserMemory(
        user_id=uid,
        space_id=sp_id,
        fact_content=clean_fact,
        category=category,
        status="active",
        source_type=source_type,
        is_locked=is_locked,
        is_active=True,         # Fix #11: set both fields consistently
        evidence_count=1,
        last_confirmed_at=now,
        expires_at=expires_at,
        embedding=fact_emb,
        source_session_id=sid
    )
    db.add(new_mem)
    await db.flush()

    # Link session evidence
    if sid:
        await record_session_evidence(db, new_mem.id, sid, message_ids)

    # 7. Apply supersession — Fix #11: use helper to keep both fields in sync
    superseded_ids = []
    for old_mem in to_supersede:
        old_mem.status = "superseded"
        sync_active_flag(old_mem)          # keeps is_active = False
        old_mem.superseded_by_id = new_mem.id
        superseded_ids.append(str(old_mem.id))

    return {
        "status": "SAVED",
        "memory_id": str(new_mem.id),
        "fact": clean_fact,
        "category": category,
        "space_id": str(sp_id) if sp_id else None,
        "source_session_id": str(sid) if sid else None,
        "superseded_memories": superseded_ids,
        "decision": "REPLACE" if superseded_ids else "NEW"
    }

async def delete_memory_with_tombstone(
    db: AsyncSession,
    user_id: Union[str, uuid.UUID],
    memory_id: Union[str, uuid.UUID],
    tombstone_ttl_days: Optional[int] = TOMBSTONE_TTL_DAYS,
    *, forget_everywhere: bool = False
) -> bool:
    """
    Permanently erases a user memory and its supporting evidence, and leaves a tombstone
    so background extraction doesn't learn the same fact again. The tombstone keeps only a
    SHA-256 hash of the text (exact repeats) and the embedding (paraphrases), never the
    text. It expires after ``tombstone_ttl_days`` (None = never); an explicit "remember"
    from the user still overrides it.
    """
    uid = _to_uuid(user_id)
    mid = _to_uuid(memory_id)
    if not uid or not mid:
        return False

    stmt = select(UserMemory).where((UserMemory.id == mid) & (UserMemory.user_id == uid))
    res = await db.execute(stmt)
    mem = res.scalar_one_or_none()
    if not mem:
        return False

    if forget_everywhere or tombstone_ttl_days is None:
        tombstone_ttl_days = None
        memory_scope = True if forget_everywhere else UserMemory.space_id == mem.space_id
        chat_scope = True if forget_everywhere else Session.space_id == mem.space_id
        # Suppress copies and their source chats, retaining the user's original transcripts.
        copies = (await db.scalars(select(UserMemory).where(
            UserMemory.user_id == uid, memory_scope,
            func.lower(func.trim(UserMemory.fact_content)) == mem.fact_content.strip().lower()
        ))).all()
        sources = {m.source_session_id for m in copies if m.source_session_id}
        sources.update((await db.scalars(select(MemorySessionEvidence.session_id).where(
            MemorySessionEvidence.memory_id.in_([m.id for m in copies])
        ))).all())
        sources.update((await db.scalars(select(Message.session_id).join(Session).where(
            Session.user_id == uid, chat_scope, Message.content.icontains(mem.fact_content, autoescape=True)
        ))).all())
        for summary in (SessionSummary, EpisodeSummary):
            sources.update((await db.scalars(select(summary.session_id).join(Session).where(
                Session.user_id == uid, chat_scope, summary.user_id == uid,
                summary.summary_content.icontains(mem.fact_content, autoescape=True)
            ))).all())
        # Follow recorded memory use into later replies, then follow prior-chat
        # references transitively. Those transcripts can repeat the answer verbatim
        # without containing the saved fact's full sentence.
        frontier = {str(m.id) for m in copies} | {str(sid) for sid in sources}
        while frontier:
            referenced = select(Message.session_id).join(Session).where(
                Session.user_id == uid, chat_scope, Message.session_id.not_in(sources),
                or_(*(Message.meta["memories_used"].contains([{"id": ref}]) for ref in sorted(frontier))),
            ).distinct()
            discovered = set((await db.scalars(referenced)).all())
            sources.update(discovered)
            frontier = {str(sid) for sid in discovered}
        if sources:
            await db.execute(update(Session).where(Session.user_id == uid, chat_scope, Session.id.in_(sources))
                             .values(memory_excluded=True, learning_progress=[], updated_at=Session.updated_at))
        for copy in copies:
            if copy.id != mid:
                await db.delete(copy)
        await db.execute(delete(MemoryConflict).where(
            MemoryConflict.user_id == uid,
            True if forget_everywhere else MemoryConflict.proposed_space_id == mem.space_id,
            func.lower(func.trim(MemoryConflict.proposed_fact)) == mem.fact_content.strip().lower()
        ))

    key = fact_hash(mem.fact_content or "")
    # One tombstone per fact and scope: replace an older one (hashed or legacy plain text).
    await db.execute(delete(MemoryTombstone).where(
        (MemoryTombstone.user_id == uid) &
        MemoryTombstone.all_scopes.is_(forget_everywhere) &
        (MemoryTombstone.space_id.is_not_distinct_from(None if forget_everywhere else mem.space_id)) &
        (
            (MemoryTombstone.fact_pattern == key) |
            (func.lower(MemoryTombstone.fact_pattern) == (mem.fact_content or "").strip().lower())
        )
    ))
    space_id = mem.space_id
    db.add(MemoryTombstone(
        user_id=uid,
        space_id=None if forget_everywhere else space_id,
        all_scopes=forget_everywhere,
        fact_pattern=key,
        embedding=mem.embedding,
        expires_at=(
            datetime.now(timezone.utc) + timedelta(days=tombstone_ttl_days)
            if tombstone_ttl_days else None
        ),
    ))
    await db.delete(mem)
    await db.flush()
    return True

async def cleanup_session_memories(
    session_id: Union[str, uuid.UUID],
    user_id: Union[str, uuid.UUID],
    db: AsyncSession,
    space_id: Optional[Union[str, uuid.UUID]] = None,
) -> Dict[str, int]:
    """
    Safe Multi-Session Provenance Cleanup:
    When a chat session is deleted:
    - Removes this session's evidence links.
    - Deletes auto-facts supported ONLY by this deleted session.
    - Corroborated or locked facts survive.
    - NEVER resurrects outdated parent facts (no zombie revival).
    - Cleans up episode summaries and session summary.

    Fix #2: Rewrites the N+1 per-memory query loop into two bulk SQL queries:
      1. A single GROUP BY to count remaining evidence per memory candidate.
      2. Bulk DELETE for orphaned memories + bulk UPDATE for multi-session evidence counts.
    """
    sid = _to_uuid(session_id)
    uid = _to_uuid(user_id)
    sp_id = _to_uuid(space_id)
    if not sid or not uid:
        return {"deleted_memories": 0, "preserved_memories": 0, "deleted_summaries": 0}

    # 1. Collect all candidate memory IDs linked to this session (evidence table + source_session_id)
    ev_stmt = select(MemorySessionEvidence.memory_id).where(MemorySessionEvidence.session_id == sid)
    ev_res = await db.execute(ev_stmt)
    linked_from_evidence = set(ev_res.scalars().all())

    src_stmt = select(UserMemory.id).where(
        (UserMemory.source_session_id == sid) &
        (UserMemory.user_id == uid)
    )
    src_res = await db.execute(src_stmt)
    all_candidate_ids = linked_from_evidence.union(src_res.scalars().all())

    if not all_candidate_ids:
        # Nothing to clean up — just wipe summaries
        await db.execute(delete(EpisodeSummary).where(EpisodeSummary.session_id == sid))
        sum_del = await db.execute(delete(SessionSummary).where(SessionSummary.session_id == sid))
        return {"deleted_memories": 0, "preserved_memories": 0, "deleted_summaries": sum_del.rowcount or 0}

    # 2. Remove this session's evidence links first
    await db.execute(delete(MemorySessionEvidence).where(MemorySessionEvidence.session_id == sid))
    await db.flush()

    # Fix #2: Single bulk query — count remaining evidence per candidate after removal
    candidate_list = list(all_candidate_ids)
    remaining_counts_stmt = (
        select(
            MemorySessionEvidence.memory_id,
            func.count(MemorySessionEvidence.session_id).label("remaining")
        )
        .where(MemorySessionEvidence.memory_id.in_(candidate_list))
        .group_by(MemorySessionEvidence.memory_id)
    )
    remaining_rows = (await db.execute(remaining_counts_stmt)).all()
    remaining_map: Dict[uuid.UUID, int] = {row.memory_id: row.remaining for row in remaining_rows}

    # 3. Bulk load all candidate UserMemory rows in one query
    mems_stmt = (
        select(UserMemory)
        .where(
            (UserMemory.id.in_(candidate_list)) &
            (UserMemory.user_id == uid)
        )
    )
    all_mems = (await db.execute(mems_stmt)).scalars().all()

    deleted_count = 0
    preserved_count = 0

    for mem in all_mems:
        if mem.is_locked:
            preserved_count += 1
            continue

        rem_count = remaining_map.get(mem.id, 0)

        if rem_count == 0:
            # Memory was supported only by this deleted session — remove it
            await db.delete(mem)
            deleted_count += 1
        else:
            # Update evidence_count to match actual remaining links
            mem.evidence_count = rem_count
            preserved_count += 1

    await db.flush()

    # 4. Remove episode summaries and session summary for this session
    await db.execute(delete(EpisodeSummary).where(EpisodeSummary.session_id == sid))
    sum_del = await db.execute(delete(SessionSummary).where(SessionSummary.session_id == sid))
    deleted_summaries = sum_del.rowcount or 0
    return {
        "deleted_memories": deleted_count,
        "preserved_memories": preserved_count,
        "deleted_summaries": deleted_summaries
    }
