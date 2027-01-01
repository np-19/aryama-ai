import asyncio
import json
import logging
import signal
import uuid
from dataclasses import dataclass
from datetime import datetime, timezone, timedelta
from typing import Optional, List, Dict, Any
from sqlalchemy import select, update, delete, func, text, desc
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm.attributes import flag_modified

from app.core.config import settings
from app.core.logging_config import configure_console_logging
from app.core.gemini_helper import generate_with_gemini_fallback
from app.db.database import AsyncSessionLocal
from app.db.models import (
    User, Space, Session as DbSession, Message, UserMemory,
    EpisodeSummary, SessionSummary, MemorySessionEvidence, Document, MemoryTombstone,
)
from app.core.embeddings import close_embeddings_client, get_embedding
from app.core.jobs import MEMORY_JOBS, close_job_queues, enqueue_memory_task, migrate_legacy_queue, run_job_worker
from app.core.queue import close_redis
from app.db.guest_sessions import expire_guest_sessions
from app.orchestrator.memory_prompts import PROGRESS_CRITERIA, SUMMARY_EVIDENCE
from app.services.memory_service import reconcile_saved_memory, save_fact_fast, cleanup_session_memories
from app.services.space_progress import VALID_PROGRESS_LEVELS, list_space_progress, upsert_space_progress

configure_console_logging(sql_logging=settings.SQL_LOGGING)
logger = logging.getLogger("memory_worker")

EPISODE_SUMMARY_PROMPT = f"""Summarize this conversation excerpt for future recall.
{SUMMARY_EVIDENCE}
- summary: Write 3–4 concise plain sentences about key topics, decisions and outcomes. Keep specific tools, filenames and error codes. For learning, lead with the stopping point, demonstrated skills, open questions and agreed next exercise.
- progress: {PROGRESS_CRITERIA}
Reuse exact topic titles from <ExistingSpaceProgress>. Include next only when agreed.
- global_facts: Extract only durable personal facts or repeatable preferences explicitly stated by the user that apply across unrelated Spaces. A recurring format preference may apply to a particular type of task. Exclude project details, local goals, one-off requests, sensitive, forgotten, superseded and temporary facts. Cite the original user turn number. Choose one category from preference, background, constraint or identity.
Return only JSON. Use empty arrays when nothing qualifies. Limit each array to five items.
{{"summary": "...", "progress": [{{"topic":"...", "level":"practicing","next":"..."}}], "global_facts": [{{"turn":1, "fact":"...", "category":"preference", "ttl_days":null}}]}}
"""

SESSION_ROLLUP_PROMPT = f"""Merge the previous digest and new episode into one searchable session digest.
{SUMMARY_EVIDENCE}
Keep distinctive early topics, key decisions, outcomes, tools, filenames and technologies. Avoid repeating overlapping events.
For learning, lead with the latest meaningful stopping point and unresolved gaps, even if a side question came later.
Output only 2–3 plain sentences without Markdown or bullets.
"""


@dataclass
class _EpisodeWindow:
    user: User
    session_obj: DbSession
    cursor: int
    start_turn: int
    end_turn: int
    first_id: uuid.UUID
    last_id: uuid.UUID
    space_id: Optional[uuid.UUID]
    title: Optional[str]
    previous_text: Optional[str]
    dialogue: str
    episode_prompt: str
    user_turns: Dict[int, str]
    shareable: set[str]
    snapshot: Dict[uuid.UUID, tuple[int, str, str, Optional[str]]]


async def _load_episode_window(
    db: AsyncSession,
    sid: uuid.UUID,
    uid: uuid.UUID,
    force_idle: bool,
) -> Optional[_EpisodeWindow]:
    user = (await db.execute(select(User).where(User.id == uid))).scalar_one_or_none()
    if not user or not user.memory_enabled or not user.memory_learning:
        return None

    session_obj = (await db.execute(select(DbSession).where(DbSession.id == sid))).scalar_one_or_none()
    if not session_obj or session_obj.user_id != uid or session_obj.memory_excluded:
        return None

    space = await db.get(Space, session_obj.space_id) if session_obj.space_id else None
    if session_obj.space_id and (not space or space.memory_mode == "off" or space.user_id != uid):
        return None

    cursor = session_obj.last_summarized_turn_seq or 0
    start_turn = max(1, cursor - 1)
    # Page by turns, including overlap. A backlog never produces an unbounded prompt.
    messages = (await db.scalars(select(Message).where(
        Message.session_id == sid,
        Message.is_active.is_(True),
        Message.memory_access.in_(("local", "share")),
        Message.turn_seq >= start_turn,
        Message.role.in_(("user", "model")),
    ).order_by(Message.turn_seq, Message.created_at).limit(20))).all()
    complete = {m.turn_seq for m in messages if m.role == "model"}
    if not complete or max(complete) <= cursor:
        return None
    end_turn = max(complete)
    stride = 4 if space else 8
    if cursor and not force_idle and end_turn - cursor < stride:
        return None
    slice_msgs = [m for m in messages if m.turn_seq in complete]
    if len(slice_msgs) < 2:
        return None
    user_turns = {m.turn_seq: str(m.id) for m in slice_msgs if m.role == "user" and m.turn_seq > cursor}
    if not user_turns:
        return None
    shareable = {str(m.id) for m in slice_msgs if m.role == "user" and m.memory_access == "share"}

    transcript = []
    for m in slice_msgs:
        role_label = "User" if m.role == "user" else "Assistant"
        excerpt = m.content if len(m.content) <= 600 else m.content[:350] + " … " + m.content[-250:]
        transcript.append(f"[Turn {m.turn_seq}] {role_label}: {excerpt}")
    dialogue = "\n".join(transcript)
    if space:
        existing_progress = await list_space_progress(db, uid, space.id, limit=25)
        if existing_progress:
            existing_lines = "\n".join(f"- [{p.level}] {p.topic}" for p in existing_progress)
            dialogue = f"<ExistingSpaceProgress>\n{existing_lines}\n</ExistingSpaceProgress>\n\n{dialogue}"

    episode_prompt = EPISODE_SUMMARY_PROMPT
    if cursor:
        episode_prompt += (
            f"Turns through {cursor} are prior context. Extract progress and global_facts "
            "only from later turns. Use the overlap to resolve references and corrections.\n"
        )
    snapshot = {m.id: (m.turn_seq, m.role, m.content, m.memory_access) for m in slice_msgs}
    previous_text = await db.scalar(select(SessionSummary.summary_content).where(SessionSummary.session_id == sid))
    return _EpisodeWindow(
        user=user,
        session_obj=session_obj,
        cursor=cursor,
        start_turn=start_turn,
        end_turn=end_turn,
        first_id=slice_msgs[0].id,
        last_id=slice_msgs[-1].id,
        space_id=session_obj.space_id,
        title=session_obj.title,
        previous_text=previous_text,
        dialogue=dialogue,
        episode_prompt=episode_prompt,
        user_turns=user_turns,
        shareable=shareable,
        snapshot=snapshot,
    )


async def _revalidate_episode_window(
    db: AsyncSession,
    sid: uuid.UUID,
    uid: uuid.UUID,
    window: _EpisodeWindow,
) -> tuple[bool, Optional[SessionSummary], Optional[Space]]:
    # Generation was outside the lock. Recheck the branch, policy and cursor before saving.
    if not await db.scalar(select(DbSession.id).where(DbSession.id == sid).with_for_update()):
        return False, None, None
    await db.refresh(window.session_obj)
    await db.refresh(window.user)
    space = await db.get(Space, window.space_id, populate_existing=True) if window.space_id else None
    previous = await db.scalar(select(SessionSummary).where(SessionSummary.session_id == sid))
    if (previous.summary_content if previous else None) != window.previous_text:
        await db.rollback()
        return False, None, None
    if (
        not window.user.memory_enabled
        or not window.user.memory_learning
        or window.session_obj.memory_excluded
        or window.session_obj.user_id != uid
        or window.session_obj.space_id != window.space_id
        or (window.space_id and (not space or space.user_id != uid or space.memory_mode == "off"))
        or window.session_obj.last_summarized_turn_seq != window.cursor
    ):
        await db.rollback()
        return False, None, None

    current_messages = (await db.execute(select(
        Message.id, Message.turn_seq, Message.role, Message.content, Message.memory_access
    ).where(
        Message.session_id == sid,
        Message.id.in_(window.snapshot),
        Message.is_active.is_(True),
        Message.memory_access.in_(("local", "share")),
    ))).all()
    if {row.id: (row.turn_seq, row.role, row.content, row.memory_access) for row in current_messages} != window.snapshot:
        await db.rollback()
        return False, None, None
    return True, previous, space


async def _apply_episode_progress(
    db: AsyncSession,
    sid: uuid.UUID,
    uid: uuid.UUID,
    space: Optional[Space],
    session_obj: DbSession,
    parsed: Dict[str, Any],
) -> None:
    if not space or not isinstance(parsed.get("progress"), list):
        return
    topics: Dict[str, Dict[str, Any]] = {}
    progress_items: List[Dict[str, str]] = []
    for item in parsed["progress"][:5]:
        if not isinstance(item, dict) or item.get("level") not in VALID_PROGRESS_LEVELS:
            continue
        topic = str(item.get("topic") or "").strip()[:160]
        if not topic:
            continue
        next_val = str(item.get("next") or item.get("next_step") or "").strip()[:300]
        topics[topic.casefold()] = {
            "topic": topic[:100],
            "level": item["level"],
            "next": next_val[:200],
        }
        progress_items.append({
            "topic": topic,
            "level": item["level"],
            "next_step": next_val,
        })
    for item in session_obj.learning_progress:
        topics.setdefault(item["topic"].casefold(), item)
    session_obj.learning_progress = list(topics.values())[:20]
    if progress_items:
        await upsert_space_progress(
            db=db,
            user_id=uid,
            space_id=space.id,
            items=progress_items,
            source_session_id=sid,
            fuzzy_match=True,
        )


async def _extract_global_facts(
    db: AsyncSession,
    sid: uuid.UUID,
    uid: uuid.UUID,
    user: User,
    space: Optional[Space],
    window: _EpisodeWindow,
    parsed: Dict[str, Any],
) -> List[str]:
    pending: List[str] = []
    facts = parsed.get("global_facts")
    if not isinstance(facts, list) or (space and not (user.memory_share and space.memory_mode == "default")):
        return pending
    for gf in facts[:5]:
        if not isinstance(gf, dict) or type(gf.get("turn")) is not int:
            continue
        source = window.user_turns.get(gf["turn"])
        fact = str(gf.get("fact") or "").strip()
        cat = gf.get("category")
        ttl = gf.get("ttl_days")
        if not source or not fact or len(fact) > 500 or cat not in ("preference", "background", "constraint", "identity"):
            continue
        if ttl is not None and (type(ttl) is not int or not 1 <= ttl <= 36500):
            continue
        # A deliberate local save on this turn must not be promoted by extraction.
        if space and source not in window.shareable:
            continue
        if space and await db.scalar(select(MemorySessionEvidence.memory_id).join(UserMemory).where(
            MemorySessionEvidence.session_id == sid,
            UserMemory.space_id == space.id,
            MemorySessionEvidence.message_ids.contains([source]),
        ).limit(1)):
            continue
        result = await save_fact_fast(
            db=db, user_id=uid, fact=fact, category=cat, space_id=None,
            session_id=sid, message_ids=[source], ttl_days=ttl,
        )
        if result.get("status") == "PENDING":
            pending.append(result["memory_id"])
    return pending


async def summarize_episode_block(
    session_id: str, user_id: str, force_idle: bool = False, db: Optional[AsyncSession] = None
) -> Optional[str]:
    """Summarize completed turns in overlapping windows and update the session digest."""
    should_close_db = db is None
    if db is None:
        db = AsyncSessionLocal()

    try:
        sid = uuid.UUID(str(session_id))
        uid = uuid.UUID(str(user_id))

        window = await _load_episode_window(db, sid, uid, force_idle)
        if not window:
            return None

        if should_close_db:
            await db.rollback()
        raw_summary = await generate_with_gemini_fallback(
            contents=window.dialogue, system_instruction=window.episode_prompt,
            temperature=0.2, response_mime_type="application/json",
        )
        if not raw_summary:
            return None

        parsed = json.loads(raw_summary)
        summary_text = parsed.get("summary") if isinstance(parsed, dict) else None
        if not isinstance(summary_text, str) or not summary_text.strip():
            return None
        summary_text = summary_text.strip()[:2400]
        session_digest = summary_text
        if window.previous_text is not None:
            digest = await generate_with_gemini_fallback(
                contents=f"Previous: {window.previous_text[:2400]}\nNew: {summary_text}",
                system_instruction=SESSION_ROLLUP_PROMPT, temperature=0.1,
            )
            session_digest = (digest or (window.previous_text + " " + summary_text))[-2400:]
        # Embed both views in parallel while the conversation is unlocked.
        embed_input = f"{window.title}\n{session_digest}"
        ep_emb, summary_emb = await asyncio.gather(get_embedding(summary_text), get_embedding(embed_input))

        valid, previous, space = await _revalidate_episode_window(db, sid, uid, window)
        if not valid:
            return None

        await _apply_episode_progress(db, sid, uid, space, window.session_obj, parsed)
        pending = await _extract_global_facts(db, sid, uid, window.user, space, window, parsed)

        db.add(EpisodeSummary(
            session_id=sid, user_id=uid, start_turn_seq=window.start_turn, end_turn_seq=window.end_turn,
            start_message_id=window.first_id, end_message_id=window.last_id,
            summary_content=summary_text, embedding=ep_emb,
        ))
        if not previous:
            previous = SessionSummary(session_id=sid, user_id=uid)
            db.add(previous)
        previous.summary_content = session_digest
        previous.embedding = summary_emb
        previous.updated_at = datetime.now(timezone.utc)
        window.session_obj.last_summarized_turn_seq = window.end_turn
        # Background bookkeeping must not reorder chats or reset the idle timer.
        flag_modified(window.session_obj, "updated_at")
        await db.commit()
        for mid in pending:
            await enqueue_memory_task("reconcile_memory", {"user_id": str(uid), "memory_id": mid})
        logger.info(f"Summarized episode turns {window.start_turn}..{window.end_turn} for session {session_id}")
        return summary_text
    except Exception as e:
        await db.rollback()
        logger.error("Memory episode summary failed (%s)", type(e).__name__)
        return None
    finally:
        if should_close_db:
            await db.close()

# Backward compatibility wrappers
async def summarize_session(session_id: str, user_id: str, db: Optional[AsyncSession] = None) -> Optional[str]:
    return await summarize_episode_block(session_id=session_id, user_id=user_id, force_idle=True, db=db)

async def rollback_session_memories(session_id: str, user_id: str, db: Optional[AsyncSession] = None) -> Dict[str, Any]:
    should_close_db = False
    if db is None:
        db = AsyncSessionLocal()
        should_close_db = True
    try:
        res = await cleanup_session_memories(session_id, user_id, db)
        await db.commit()
        return {
            "deleted_memories": res["deleted_memories"],
            "restored_memories": 0,  # Never resurrect zombie facts
            "deleted_summaries": res["deleted_summaries"]
        }
    except Exception as e:
        await db.rollback()
        logger.error("Memory rollback failed (%s)", type(e).__name__)
        return {"deleted_memories": 0, "restored_memories": 0, "deleted_summaries": 0}
    finally:
        if should_close_db:
            await db.close()

async def recover_pending_facts():
    """Postgres is authoritative, including during Redis outages and restarts."""
    async with AsyncSessionLocal() as db:
        jobs = (await db.execute(select(UserMemory.user_id, UserMemory.id).join(User).where(
            UserMemory.status == "pending", User.memory_enabled.is_(True),
            User.memory_learning.is_(True) | (UserMemory.source_type == "explicit")
        ).order_by(UserMemory.updated_at).limit(32))).all()
    for uid, mid in jobs:
        async with AsyncSessionLocal() as db:
            try:
                result = await reconcile_saved_memory(db, uid, mid, release_remote=True)
                if result["status"] == "PAUSED":
                    await db.execute(update(UserMemory).where(UserMemory.id == mid).values(updated_at=func.now()))
                await db.commit()
            except Exception as exc:
                await db.rollback()
                logger.warning("Pending memory will retry (%s)", type(exc).__name__)


async def expire_temporary_chats():
    from app.db.models import StoredFile
    from app.services.attachment_cleanup import queue_attachment_cleanup

    async with AsyncSessionLocal() as db:
        chats = (await db.scalars(select(DbSession).where(
            DbSession.temporary_until <= func.now()
        ).order_by(DbSession.temporary_until).limit(50).with_for_update(skip_locked=True))).all()
        keys = set()
        for chat in chats:
            keys.update(await db.scalars(select(StoredFile.storage_key).where(StoredFile.session_id == chat.id)))
            keys.update(await db.scalars(select(Document.storage_key).where(
                Document.session_id == chat.id, Document.storage_key.isnot(None),
            )))
            await db.delete(chat)
        await queue_attachment_cleanup(db, keys)
        await db.commit()


async def run_periodic_maintenance() -> None:
    """
    Runs TTL expiration (memories + tombstones), idle episode summarization,
    and recovery of pending facts.

    Fix #10: Expired tombstones are now purged in the maintenance cycle.
    """
    from app.services.attachment_cleanup import clean_queued_attachments, expire_space_file_uploads

    from app.workers.source_worker import recover_source_syncs

    for operation in (
        expire_guest_sessions, expire_temporary_chats, expire_space_file_uploads,
        clean_queued_attachments, recover_source_syncs, recover_pending_facts,
    ):
        try:
            await operation()
        except Exception as exc:
            logger.error("%s failed (%s)", operation.__name__, type(exc).__name__)
    async with AsyncSessionLocal() as db:
        now = datetime.now(timezone.utc)
        try:
            # 1. Expire TTL memories and mark affected profiles dirty
            exp_stmt = (
                update(UserMemory)
                .where(
                    (UserMemory.status == "active") &
                    (UserMemory.expires_at.isnot(None)) &
                    (UserMemory.expires_at <= now)
                )
                .values(status="expired", is_active=False)
                .returning(UserMemory.user_id, UserMemory.space_id)
            )
            expired_rows = (await db.execute(exp_stmt)).all()
            if expired_rows:
                logger.info(f"Expired {len(expired_rows)} TTL memory facts.")

            from app.db.models import GuestSessionDeletion
            await db.execute(delete(GuestSessionDeletion).where(GuestSessionDeletion.expires_at <= now))

            # Fix #10: Purge expired tombstones so users can re-learn previously-deleted facts
            ts_del = await db.execute(
                delete(MemoryTombstone)
                .where(
                    (MemoryTombstone.expires_at.isnot(None)) &
                    (MemoryTombstone.expires_at <= now)
                )
            )
            if ts_del.rowcount and ts_del.rowcount > 0:
                logger.info(f"Purged {ts_del.rowcount} expired memory tombstones.")

            await db.commit()
            # 2. Idle sessions episode summarization (idle >= 5 min and has unsummarized turns)
            five_mins_ago = now - timedelta(minutes=5)
            max_turn_subq = (
                select(func.coalesce(func.max(Message.turn_seq), 0))
                .where(Message.session_id == DbSession.id, Message.is_active.is_(True),
                       Message.role == "model", Message.memory_access.in_(("local", "share")))
                .scalar_subquery()
            )
            idle_stmt = (
                select(DbSession.id, DbSession.user_id)
                .join(User, User.id == DbSession.user_id)
                .outerjoin(Space, Space.id == DbSession.space_id)
                .where(
                    (DbSession.user_id.isnot(None)) &
                    (User.memory_enabled == True) &
                    User.memory_learning.is_(True) & DbSession.memory_excluded.is_(False) &
                    (DbSession.space_id.is_(None) | (Space.memory_mode != "off")) &
                    (DbSession.updated_at <= five_mins_ago) &
                    (DbSession.last_summarized_turn_seq < max_turn_subq)
                )
                .order_by(DbSession.updated_at.desc())
                .limit(8)
            )
            idle_sessions = (await db.execute(idle_stmt)).all()
            await db.commit()
            for s_id, u_id in idle_sessions:
                await summarize_episode_block(str(s_id), str(u_id), force_idle=True)

        except Exception as e:
            logger.error("Memory maintenance failed (%s)", type(e).__name__)

async def process_memory_task(task_type: str, payload: dict) -> None:
    logger.debug("Processing memory task %s", task_type)
    if task_type == "reconcile_memory":
        async with AsyncSessionLocal() as db:
            await reconcile_saved_memory(
                db=db,
                user_id=payload.get("user_id"),
                memory_id=payload.get("memory_id"),
                session_id=payload.get("session_id"),
                source_type=payload.get("source_type", "inferred"),
                release_remote=True,
            )
            await db.commit()
    elif task_type in ["maybe_summarize_episode", "summarize_session"]:
        await summarize_episode_block(session_id=payload["session_id"], user_id=payload["user_id"], force_idle=payload.get("force_idle", False))
    elif task_type == "rollback_session_memories":
        await rollback_session_memories(session_id=payload["session_id"], user_id=payload["user_id"])
    elif task_type == "consolidate_profiles":
        logger.debug("Ignoring retired consolidate_profiles task")
    else:
        logger.warning(f"Unknown task type: {task_type}")


async def run_worker():
    """Run BullMQ consumers alongside periodic PostgreSQL maintenance."""
    from app.db.schema import require_schema
    await require_schema()
    stopped = asyncio.Event()
    force_stopped = asyncio.Event()
    loop = asyncio.get_running_loop()

    def _handle_shutdown_signal() -> None:
        if not stopped.is_set():
            logger.info("Shutdown signal received; stopping workers...")
            stopped.set()
        elif not force_stopped.is_set():
            logger.info("Second shutdown signal received; forcing immediate worker stop.")
            force_stopped.set()

    for sig in (signal.SIGINT, signal.SIGTERM):
        loop.add_signal_handler(sig, _handle_shutdown_signal)

    async def maintain():
        while not stopped.is_set():
            maint_task = asyncio.create_task(run_periodic_maintenance())
            force_task = asyncio.create_task(force_stopped.wait())
            done, pending = await asyncio.wait(
                (maint_task, force_task), return_when=asyncio.FIRST_COMPLETED,
            )
            for t in pending:
                t.cancel()
            await asyncio.gather(*pending, return_exceptions=True)
            if maint_task in done:
                await maint_task
            if stopped.is_set():
                break
            try:
                await asyncio.wait_for(stopped.wait(), timeout=60)
            except TimeoutError:
                pass

    async def process(job):
        await process_memory_task(job.name, job.data)

    from app.services.file_index import run_file_index_worker
    from app.workers.health import run_worker_health_server
    from app.workers.source_worker import run_source_worker_loop
    from app.workers.embedding_worker import run_embeddings

    try:
        async with asyncio.TaskGroup() as tasks:
            tasks.create_task(migrate_legacy_queue(stopped))
            tasks.create_task(run_job_worker(MEMORY_JOBS, process, stopped, force_stopped=force_stopped))
            tasks.create_task(run_source_worker_loop(stopped, force_stopped=force_stopped))
            tasks.create_task(run_file_index_worker(stopped, force_stopped=force_stopped))
            tasks.create_task(run_embeddings(stopped, force_stopped))
            tasks.create_task(maintain())
            if settings.WORKER_HEALTH_SERVER:
                tasks.create_task(run_worker_health_server(stopped, port=settings.PORT))
    finally:
        await close_embeddings_client()
        await close_job_queues()
        await close_redis()


if __name__ == "__main__":
    asyncio.run(run_worker())
