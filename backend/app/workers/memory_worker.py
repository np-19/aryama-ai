import asyncio
import json
import logging
import signal
import time
import uuid
from datetime import datetime, timezone, timedelta
from typing import Optional, List, Dict, Any
from sqlalchemy import select, update, delete, func, text, desc
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.logging_config import configure_console_logging
from app.core.gemini_helper import generate_with_gemini_fallback
from app.db.database import AsyncSessionLocal
from app.db.models import (
    User,
    Space,
    Session as DbSession,
    Message,
    UserMemory,
    EpisodeSummary,
    SessionSummary,
    MemoryConflict,
    MemoryTombstone,
)
from app.core.embeddings import get_embedding
from app.core.queue import pop_memory_task, ack_memory_task, retry_memory_task, recover_processing_tasks, close_redis
from app.services.memory_service import (
    save_fact_with_arbitration,
    cleanup_session_memories,
    _mark_profile_dirty
)

configure_console_logging(sql_logging=settings.SQL_LOGGING)
logger = logging.getLogger("memory_worker")

FACT_EXTRACTION_PROMPT = """You are a Memory Extraction specialist for an autonomous AI assistant.
Your goal is to inspect the latest user message in the conversation and extract ANY durable, persistent facts, preferences, background details, constraints, career info, tools, or habits the user revealed about themselves.

Guidelines:
- Extract ONLY durable facts about the user (e.g. location, tech stack, dietary preferences, habits, tools, pets, identity).
- DO NOT extract transient questions, immediate commands, code requests, or one-off conversation chatter (e.g. "What is 5*5", "Explain quantum physics", "Fix this bug", "Hello", "Thanks").
- IGNORE hypotheticals ("suppose I lived in London", "if I were using Go"), third-party mentions ("my coworker uses Mac"), and one-off debugging tasks.
- Normalize each fact into a clear, concise 3rd-person English statement. Examples:
  - User says: "mai agra me rehtaa hu" -> "User lives in Agra"
  - User says: "I only write Python and TypeScript" -> "User writes Python and TypeScript"
  - User says: "I am vegetarian" -> "User is vegetarian"
  - User says: "Switch to 4 spaces indentation" -> "User prefers 4 spaces indentation"
  - User says: "My cat's name is Luna" -> "User has a cat named Luna"
- Categorize each fact as one of: "preference", "background", "constraint", "identity", or "project".
- Determine scope: "space" if explicitly referring to the current project/workspace, otherwise "global".
- Set ttl_days: 7 for immediate bugs or weekly trips, 30 for short-term monthly sprints, or null for permanent facts.
- If no durable facts about the user are mentioned, return an empty array.

Return STRICT JSON only:
{"facts": [{"fact": "...", "category": "preference|background|constraint|identity|project", "scope": "global|space", "ttl_days": null|7|30}]}
"""

_TRIVIAL_PROMPTS = {
    "hi", "hello", "hey", "yo", "sup", "thanks", "thank you", "thx",
    "ok", "okay", "cool", "got it", "yes", "no", "sure", "yep", "nope",
    "bye", "goodbye", "good morning", "good evening", "good night"
}

async def extract_turn_facts(
    user_id: str,
    session_id: str,
    user_prompt: str,
    assistant_response: str = "",
    db: Optional[AsyncSession] = None,
    raise_on_error: bool = False
) -> List[Dict[str, Any]]:
    """
    Extracts durable user facts from a conversation turn and updates memory with arbitration.
    Respects user.memory_enabled and session.is_temporary.

    Fix #6: Each fact is now saved and committed atomically. If the arbiter raises for one
    fact, that fact is skipped/rolled-back but previously committed facts are preserved.
    """
    if not user_prompt or len(user_prompt.strip()) < 10:
        return []

    clean_prompt = user_prompt.strip().lower().rstrip("!.?,")
    if clean_prompt in _TRIVIAL_PROMPTS:
        return []

    should_close_db = False
    if db is None:
        db = AsyncSessionLocal()
        should_close_db = True

    saved_facts = []
    try:
        uid = uuid.UUID(str(user_id))
        sid = uuid.UUID(str(session_id)) if session_id else None

        # Check privacy settings
        user = (await db.execute(select(User).where(User.id == uid))).scalar_one_or_none()
        if not user or not getattr(user, "memory_enabled", True):
            return []

        session_obj = None
        if sid:
            session_obj = (await db.execute(select(DbSession).where(DbSession.id == sid))).scalar_one_or_none()
            if not session_obj or session_obj.user_id != uid or getattr(session_obj, "is_temporary", False):
                return []

        # Run extraction LLM
        turn_text = f"User: {user_prompt}\nAssistant: {assistant_response[:300]}"
        raw_json = await generate_with_gemini_fallback(
            contents=turn_text,
            system_instruction=FACT_EXTRACTION_PROMPT,
            temperature=0.0,
            response_mime_type="application/json",
        )
        if not raw_json:
            if raise_on_error:
                raise RuntimeError("Memory extraction provider returned no result")
            return []
        data = json.loads(raw_json)
        extracted_items = data.get("facts", [])
        if not extracted_items:
            return []

        # Fix #6: Save each fact individually with its own commit/rollback.
        # A failure on one fact no longer discards successfully committed facts.
        save_errors = 0
        for item in extracted_items:
            fact_str = item.get("fact", "").strip()
            cat = item.get("category", "preference").strip()
            item_scope = item.get("scope", "global")
            ttl = item.get("ttl_days")
            if not fact_str:
                continue

            target_space_id = (
                session_obj.space_id
                if (item_scope == "space" and session_obj and session_obj.space_id)
                else None
            )

            try:
                res = await save_fact_with_arbitration(
                    db=db,
                    user_id=uid,
                    fact=fact_str,
                    category=cat,
                    space_id=target_space_id,
                    session_id=sid,
                    source_type="inferred",
                    is_locked=False,
                    ttl_days=ttl
                )
                await db.commit()   # Fix #6: commit per-fact, not at the end of the loop
                saved_facts.append(res)
            except Exception as e:
                await db.rollback()
                save_errors += 1
                logger.error("Could not save an extracted memory fact (%s)", type(e).__name__)
                # Continue with remaining facts — don't abort the whole batch

        if raise_on_error and save_errors:
            raise RuntimeError(f"Failed to save {save_errors} extracted memory facts")
    except Exception as e:
        try:
            await db.rollback()
        except Exception:
            pass
        logger.error("Memory fact extraction failed (%s)", type(e).__name__)
        if raise_on_error:
            raise
    finally:
        if should_close_db:
            await db.close()

    return saved_facts

EPISODE_SUMMARY_PROMPT = """You are an Episodic Memory Summarizer for an autonomous AI assistant.
Summarize the key events, topics explored, problems diagnosed, and decisions finalized in this slice of conversation.
Guidelines:
1. Write 3 to 4 concise, high-density sentences.
2. Highlight specific languages, tools, filenames, error codes, and technical decisions agreed upon.
3. Ignore dead-end reasoning that was discarded. Focus on the final resolution.
Output ONLY plain summary text. Do not include markdown headers or bullet points.
"""

SESSION_ROLLUP_PROMPT = """You are a Session Index Summarizer for an autonomous AI assistant.
You are given several episode summaries from different windows of a conversation. 
Write a single 2-3 sentence digest that captures the ENTIRE session scope — including early topics, 
key decisions, and final outcomes. This digest is used for semantic search, so include specific 
keywords, tools, filenames, and technologies mentioned anywhere in the session.
Output ONLY plain text. No markdown, no bullets.
"""

async def summarize_episode_block(
    session_id: str,
    user_id: str,
    force_idle: bool = False,
    db: Optional[AsyncSession] = None
) -> Optional[str]:
    """
    Overlapping Episode Windowing:
    - Stride = 8 turns, Overlap = 2 turns
    - Triggers every 8 turns or when idle for >= 5 min
    - Saves EpisodeSummary and updates SessionSummary rollup

    Fix #8: SessionSummary is no longer naively overwritten with the latest episode window.
    Instead, it is rebuilt as a 2-3 sentence digest of ALL episode summaries for the session,
    ensuring long sessions remain properly indexed across their full scope.
    """
    should_close_db = False
    if db is None:
        db = AsyncSessionLocal()
        should_close_db = True

    try:
        sid = uuid.UUID(str(session_id))
        uid = uuid.UUID(str(user_id))

        user = (await db.execute(select(User).where(User.id == uid))).scalar_one_or_none()
        if not user or not user.memory_enabled:
            return None

        session_obj = (await db.execute(select(DbSession).where(DbSession.id == sid))).scalar_one_or_none()
        if (
            not session_obj
            or session_obj.user_id != uid
            or getattr(session_obj, "is_temporary", False)
        ):
            return None

        # Fetch messages for this session
        msg_stmt = (
            select(Message)
            .where((Message.session_id == sid) & (Message.is_active.is_(True)))
            .order_by(Message.turn_seq.asc(), Message.created_at.asc())
        )
        messages = (await db.execute(msg_stmt)).scalars().all()
        if len(messages) < 2:
            return None

        turn_seqs = [m.turn_seq for m in messages if m.turn_seq is not None and m.turn_seq > 0]
        max_turn = max(turn_seqs) if turn_seqs else max(1, len(messages) // 2)
        cursor = getattr(session_obj, "last_summarized_turn_seq", 0) or 0

        # Never re-summarize if there are no new turns since cursor
        turns_available = max_turn - cursor
        if turns_available <= 0:
            return None

        # On brand-new chats (< 8 turns), create an initial SessionSummary immediately
        # so semantic Cmd+K vector search finds it without waiting for an 8-turn block or idle timeout.
        need_initial_session_summary = False
        if not force_idle and turns_available < 8:
            existing_sum_id = (
                await db.execute(select(SessionSummary.id).where(SessionSummary.session_id == sid))
            ).scalar_one_or_none()
            if existing_sum_id is not None:
                return None
            need_initial_session_summary = True

        start_turn = max(1, cursor - 1) if cursor > 0 else 1  # 2-turn overlap across windows
        end_turn = max_turn

        slice_msgs = [m for m in messages if m.turn_seq >= start_turn and m.turn_seq <= end_turn]
        if not slice_msgs:
            slice_msgs = messages[-16:]

        transcript = []
        for m in slice_msgs:
            role_label = "User" if m.role == "user" else "Assistant"
            transcript.append(f"{role_label}: {m.content[:400]}")
        dialogue = "\n".join(transcript)

        summary_text = await generate_with_gemini_fallback(
            contents=dialogue,
            system_instruction=EPISODE_SUMMARY_PROMPT,
            temperature=0.2,
        )
        if not summary_text:
            return None

        if not need_initial_session_summary:
            # Save EpisodeSummary for full 8-turn block or idle sweep
            ep_emb = await get_embedding(summary_text)
            ep_entry = EpisodeSummary(
                session_id=sid,
                user_id=uid,
                start_turn_seq=start_turn,
                end_turn_seq=end_turn,
                start_message_id=slice_msgs[0].id if slice_msgs else None,
                end_message_id=slice_msgs[-1].id if slice_msgs else None,
                summary_content=summary_text,
                embedding=ep_emb
            )
            db.add(ep_entry)
            await db.flush()  # flush so the new episode is visible in the rollup query below

        # Fix #8: Build the SessionSummary as a digest of ALL episode summaries,
        # not just the latest window. This keeps the session-level index accurate for
        # long sessions where later episodes overwrite earlier context.
        all_ep_summaries = (await db.execute(
            select(EpisodeSummary.summary_content)
            .where(EpisodeSummary.session_id == sid)
            .order_by(EpisodeSummary.created_at.asc())
        )).scalars().all()

        if len(all_ep_summaries) > 1:
            # Regenerate the session-level digest from all episodes
            combined_episodes = "\n\n".join(f"[Episode {i+1}] {ep}" for i, ep in enumerate(all_ep_summaries))
            session_digest = await generate_with_gemini_fallback(
                contents=combined_episodes,
                system_instruction=SESSION_ROLLUP_PROMPT,
                temperature=0.1,
            )
            session_digest = session_digest or summary_text
        elif need_initial_session_summary or not all_ep_summaries:
            # Use the current window summary as the initial session digest
            session_digest = summary_text
        else:
            # Only one episode so far — use it directly
            session_digest = all_ep_summaries[0]

        # Embed the session digest for semantic search
        embed_input = f"{session_obj.title}\n{session_digest}"
        summary_emb = await get_embedding(embed_input)

        # Update or create SessionSummary
        sess_sum = (await db.execute(select(SessionSummary).where(SessionSummary.session_id == sid))).scalar_one_or_none()
        if sess_sum:
            sess_sum.summary_content = session_digest
            sess_sum.embedding = summary_emb
            sess_sum.updated_at = datetime.now(timezone.utc)
        else:
            sess_sum = SessionSummary(
                session_id=sid,
                user_id=uid,
                summary_content=session_digest,
                embedding=summary_emb
            )
            db.add(sess_sum)

        if not need_initial_session_summary:
            # Advance cursor to exact summarized turn boundary
            session_obj.last_summarized_turn_seq = max(cursor, end_turn)
        await db.commit()
        logger.info(f"Summarized episode turns {start_turn}..{end_turn} for session {session_id}")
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

async def consolidate_user_profiles(db: AsyncSession) -> None:
    """
    'Dreaming' consolidation pass:
    Compiles concise markdown profile blocks for users and spaces flagged as profile_dirty.

    Fix #3: Profile cap increased from 25 → 50 (global) and 15 → 30 (space).
            Character truncation now snaps to a newline boundary instead of hard-cutting mid-sentence.
    Fix #7: Batch size increased from 5 → 20 dirty users / spaces per cycle.
    """
    now = datetime.now(timezone.utc)

    # Fix #7: Process 20 dirty users per cycle (was 5) to reduce profile-compilation backlog
    dirty_users_stmt = (
        select(User)
        .where((User.profile_dirty == True) & (User.memory_enabled == True))
        .limit(20)
    )
    dirty_users = (await db.execute(dirty_users_stmt)).scalars().all()

    for u in dirty_users:
        mems_stmt = (
            select(UserMemory)
            .where(
                (UserMemory.user_id == u.id) &
                (UserMemory.space_id.is_(None)) &
                (UserMemory.status == "active") &
                (UserMemory.is_active == True) &
                ((UserMemory.expires_at.is_(None)) | (UserMemory.expires_at > now))
            )
            # Fix #3: Increase limit from 25 → 50 so more facts are compiled into the profile
            .order_by(desc(UserMemory.is_locked), desc(UserMemory.evidence_count), desc(UserMemory.last_confirmed_at))
            .limit(50)
        )
        active_mems = (await db.execute(mems_stmt)).scalars().all()

        lines = []
        for m in active_mems:
            lock_badge = "[Pinned] " if m.is_locked else ""
            lines.append(f"- {lock_badge}{m.fact_content}")

        # Fix #3: Snap truncation to a newline boundary rather than hard-cutting mid-line
        full_profile = "\n".join(lines)
        compiled_profile = _truncate_at_newline(full_profile, max_chars=3200)
        u.compiled_memory_profile = compiled_profile
        u.profile_dirty = False
        u.profile_compiled_at = now
        logger.debug("Compiled account memory profile (%s facts)", len(active_mems))

    # Fix #7: Process 20 dirty spaces per cycle (was 5)
    dirty_spaces_stmt = (
        select(Space)
        .join(User, User.id == Space.user_id)
        .where((Space.profile_dirty == True) & (User.memory_enabled == True))
        .limit(20)
    )
    dirty_spaces = (await db.execute(dirty_spaces_stmt)).scalars().all()

    for sp in dirty_spaces:
        mems_stmt = (
            select(UserMemory)
            .where(
                (UserMemory.user_id == sp.user_id) &
                (UserMemory.space_id == sp.id) &
                (UserMemory.status == "active") &
                (UserMemory.is_active == True) &
                ((UserMemory.expires_at.is_(None)) | (UserMemory.expires_at > now))
            )
            # Fix #3: Increase space limit from 15 → 30
            .order_by(desc(UserMemory.is_locked), desc(UserMemory.evidence_count), desc(UserMemory.last_confirmed_at))
            .limit(30)
        )
        active_mems = (await db.execute(mems_stmt)).scalars().all()

        lines = []
        for m in active_mems:
            lock_badge = "[Pinned] " if m.is_locked else ""
            lines.append(f"- {lock_badge}{m.fact_content}")

        full_profile = "\n".join(lines)
        sp.compiled_space_profile = _truncate_at_newline(full_profile, max_chars=2000)
        sp.profile_dirty = False
        logger.debug("Compiled Space memory profile (%s facts)", len(active_mems))

    await db.commit()


def _truncate_at_newline(text: str, max_chars: int) -> str:
    """
    Fix #3: Truncate text at a newline boundary rather than slicing mid-character.
    Returns the longest prefix that fits within max_chars without cutting a line in half.
    """
    if len(text) <= max_chars:
        return text
    # Find the last newline within the max_chars window
    cutoff = text.rfind("\n", 0, max_chars)
    if cutoff <= 0:
        # No newline found — fall back to hard cut to avoid returning empty string
        return text[:max_chars]
    return text[:cutoff]


async def run_periodic_maintenance() -> None:
    """
    Runs TTL expiration (memories + tombstones), idle episode summarization,
    and profile compilation.

    Fix #10: Expired tombstones are now purged in the maintenance cycle.
    """
    async with AsyncSessionLocal() as db:
        now = datetime.now(timezone.utc)
        try:
            # 1. Expire TTL memories
            exp_stmt = (
                update(UserMemory)
                .where(
                    (UserMemory.status == "active") &
                    (UserMemory.expires_at.isnot(None)) &
                    (UserMemory.expires_at <= now)
                )
                .values(status="expired", is_active=False)
            )
            exp_res = await db.execute(exp_stmt)
            if exp_res.rowcount and exp_res.rowcount > 0:
                logger.info(f"Expired {exp_res.rowcount} TTL memory facts.")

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

            # 2. Idle sessions episode summarization (idle >= 5 min and has unsummarized turns)
            five_mins_ago = now - timedelta(minutes=5)
            max_turn_subq = (
                select(func.coalesce(func.max(Message.turn_seq), 0))
                .where((Message.session_id == DbSession.id) & (Message.is_active.is_(True)))
                .scalar_subquery()
            )
            idle_stmt = (
                select(DbSession.id, DbSession.user_id)
                .join(User, User.id == DbSession.user_id)
                .where(
                    (DbSession.is_temporary == False) &
                    (DbSession.user_id.isnot(None)) &
                    (User.memory_enabled == True) &
                    (DbSession.updated_at <= five_mins_ago) &
                    (DbSession.last_summarized_turn_seq < max_turn_subq)
                )
                .order_by(DbSession.updated_at.desc())
                .limit(8)
            )
            idle_sessions = (await db.execute(idle_stmt)).all()
            for s_id, u_id in idle_sessions:
                await summarize_episode_block(str(s_id), str(u_id), force_idle=True, db=db)

            # 3. Compile dirty profiles
            await consolidate_user_profiles(db)

        except Exception as e:
            logger.error("Memory maintenance failed (%s)", type(e).__name__)

async def run_worker():
    """Daemon loop polling Redis queue and running periodic maintenance."""
    logger.info("Memory Worker started. Listening on Redis queue...")
    running = True

    def stop_signal(sig, frame):
        nonlocal running
        logger.info(f"Received stop signal ({sig}). Gracefully shutting down worker...")
        running = False

    try:
        loop = asyncio.get_running_loop()
        for sig in (signal.SIGINT, signal.SIGTERM):
            loop.add_signal_handler(sig, lambda s=sig: stop_signal(s, None))
    except Exception:
        pass

    last_maintenance = time.monotonic()
    try:
        recovered = await recover_processing_tasks()
        if recovered:
            logger.warning("Recovered %s memory jobs left by previous worker", recovered)
    except Exception as error:
        logger.error("Could not recover pending memory jobs (%s)", type(error).__name__)

    while running:
        try:
            # Check periodic maintenance every 60 seconds
            if time.monotonic() - last_maintenance > 60:
                last_maintenance = time.monotonic()
                await run_periodic_maintenance()

            task = await pop_memory_task(timeout=2)
            if not task:
                await asyncio.sleep(0.1)
                continue

            task_type = task.get("task_type")
            payload = task.get("payload", {})
            logger.debug("Processing memory task %s", task_type)
            try:
                if task_type == "extract_turn_facts":
                    await extract_turn_facts(
                        user_id=payload.get("user_id"), session_id=payload.get("session_id"),
                        user_prompt=payload.get("user_prompt"), assistant_response=payload.get("assistant_response", ""),
                        raise_on_error=True
                    )
                elif task_type in ["maybe_summarize_episode", "summarize_session"]:
                    await summarize_episode_block(session_id=payload.get("session_id"), user_id=payload.get("user_id"), force_idle=payload.get("force_idle", False))
                elif task_type == "rollback_session_memories":
                    await rollback_session_memories(session_id=payload.get("session_id"), user_id=payload.get("user_id"))
                elif task_type == "consolidate_profiles":
                    async with AsyncSessionLocal() as db:
                        await consolidate_user_profiles(db)
                else:
                    logger.warning(f"Unknown task type: {task_type}")
                await ack_memory_task(task)
            except Exception as error:
                logger.error("Memory task %s failed (%s)", task_type, type(error).__name__)
                await retry_memory_task(task)

        except asyncio.CancelledError:
            break
        except Exception as e:
            logger.error("Memory worker loop failed (%s)", type(e).__name__)
            await asyncio.sleep(1.0)

    await close_redis()
    logger.info("Memory Worker terminated.")

if __name__ == "__main__":
    asyncio.run(run_worker())
