"""Load memory and conversation evidence permitted for the current scope."""
from dataclasses import dataclass
from datetime import datetime, timezone
import logging
from typing import Any, Dict
import uuid

import anyio
from sqlalchemy import func, select

from app.core.embeddings import get_embedding
from app.db.database import AsyncSessionLocal
from app.db.models import Message, Session as DbSession, SessionSummary, Space, User, UserMemory
from app.services.hybrid_search import topic_query
from app.services.memory_recall import (
    cache_query_vector, cached_query_vector, confirmed_paraphrase_fact, direct_fact_id,
    profile, ranked_facts, recall_terms,
)
from app.services.space_progress import format_progress_for_prompt, list_space_progress

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class MemoryContext:
    session_id: str
    user_id: str | None
    space_id: str | None
    memory_excluded: bool

    async def load(self, prompt: str = "") -> Dict[str, Any]:
        """Read live, ranked facts and eligible history under the account and Space policy."""
        return await self._load(prompt, may_embed=True)

    async def _load(self, prompt: str, *, may_embed: bool) -> Dict[str, Any]:
        ctx = {
            "memory_enabled": False,
            "core_profile": "",
            "space_profile": "",
            "space_progress": "",
            "recent_digest": "",
            "references": []
        }
        if not self.user_id or self.memory_excluded:
            return ctx

        try:
            async with AsyncSessionLocal() as session:
                uid = uuid.UUID(str(self.user_id))
                user = (await session.execute(select(User).where(User.id == uid))).scalar_one_or_none()
                if not user or not getattr(user, "memory_enabled", True):
                    return ctx
                sp_uuid = uuid.UUID(str(self.space_id)) if self.space_id else None
                space = None
                if sp_uuid:
                    space = await session.scalar(select(Space).where(Space.id == sp_uuid, Space.user_id == uid))
                    if not space or space.memory_mode == "off":
                        return ctx
                local = bool(space and space.memory_mode == "space")
                ctx.update(memory_enabled=True, space_only=local, allow_learning=user.memory_learning,
                           allow_history=user.memory_history, allow_share=user.memory_share and not local)
                now = datetime.now(timezone.utc)
                resume = prompt.lower().strip(" .!?") in {
                    "", "continue", "let's continue", "resume", "where did we leave off",
                    "pick up where we left off", "what's next", "next", "start",
                    "lets start", "let's start", "keep going", "go on", "where were we",
                    "continue from where we left off",
                }
                subject, topic = recall_terms(prompt)
                if resume:
                    topic = None
                query_text = subject[:1500]
                paraphrase_fact = None
                if topic is not None and (sp_uuid is None or local):
                    paraphrase_fact = await confirmed_paraphrase_fact(session, uid, sp_uuid, now, subject)
                vector = cached_query_vector(uid, query_text) if topic is not None else None
                direct = None
                if topic is not None and vector is None and sp_uuid is None and paraphrase_fact is None:
                    direct = await direct_fact_id(session, uid, now, subject)
                if may_embed and topic is not None and vector is None and direct is None and paraphrase_fact is None:
                    scope = UserMemory.space_id == sp_uuid
                    if not local:
                        scope = scope | UserMemory.space_id.is_(None)
                    # Skip the external query when there are no eligible vectors.
                    has_vectors = await session.scalar(select(UserMemory.id).where(
                        UserMemory.user_id == uid, scope, UserMemory.is_active.is_(True),
                        UserMemory.status == "active", UserMemory.embedding.isnot(None),
                        UserMemory.expires_at.is_(None) | (UserMemory.expires_at > now)
                    ).limit(1))
                    if has_vectors:
                        await session.close()
                        with anyio.move_on_after(0.65):
                            cache_query_vector(uid, query_text, await get_embedding(query_text))
                        # Reload policy and eligible facts after the provider wait.
                        return await self._load(prompt, may_embed=False)
                if not local:
                    rows = [paraphrase_fact] if paraphrase_fact is not None else (await session.execute(
                        ranked_facts(uid, None, now, topic, vector, broad=resume, preferred_id=direct)
                    )).all()
                    ctx["core_profile"] = profile(rows, ctx["references"], "Global User Profile", 600 if space else 800)
                if space:
                    rows = [paraphrase_fact] if paraphrase_fact is not None else (await session.execute(
                        ranked_facts(uid, sp_uuid, now, topic, vector, broad=resume)
                    )).all()
                    ctx["space_profile"] = profile(rows, ctx["references"], f"Space: {space.name}", 800)
                    ctx["space_progress"], latest_progress_topic = await _progress(
                        session, uid, sp_uuid, user.memory_history,
                    )
                    if resume and user.memory_history:
                        anchor = await session.scalar(select(UserMemory.fact_content).where(
                            UserMemory.user_id == uid, UserMemory.space_id == sp_uuid,
                            UserMemory.category == "project", UserMemory.is_active.is_(True),
                            UserMemory.status == "active",
                            UserMemory.expires_at.is_(None) | (UserMemory.expires_at > now)
                        ).order_by(UserMemory.last_confirmed_at.desc()).limit(1))
                        topic = topic_query(latest_progress_topic or anchor or "")
                if not user.memory_history:
                    return ctx
                await self._add_history(session, ctx, uid, sp_uuid, resume, topic)
        except Exception as e:
            logger.warning("Could not build memory context (%s)", type(e).__name__)

        return ctx

    async def _add_history(self, session, ctx, uid, sp_uuid, resume, topic):
        cur_sid = uuid.UUID(str(self.session_id)) if self.session_id else None
        columns = [DbSession.id, DbSession.title, SessionSummary.summary_content]
        if self.space_id:
            # Summaries can lag. Include the latest exchange even before the worker runs.
            for role, size in (("user", 180), ("model", 220)):
                columns.append(
                    select(func.right(Message.content, size))
                    .where(Message.session_id == DbSession.id, Message.role == role, Message.memory_access != "off",
                           Message.is_active.is_(True))
                    .order_by(Message.created_at.desc())
                    .limit(1).scalar_subquery()
                )
        rec_stmt = (
            select(*columns)
            .outerjoin(SessionSummary, DbSession.id == SessionSummary.session_id)
            .where(
                DbSession.memory_excluded.is_(False) &
                (DbSession.user_id == uid) &
                (DbSession.space_id == sp_uuid) &
                ((DbSession.id != cur_sid) if cur_sid else True)
            )
            .order_by(DbSession.updated_at.desc())
            .limit(4)
        )
        rec_sessions = (await session.execute(rec_stmt)).all() if resume or topic is None else []
        # Add a matching passage even if it came from a much older chat.
        rec_lines = []
        hit = None
        if topic is not None:
            hit = (await session.execute(
                select(DbSession.id, DbSession.title, Message.role,
                       func.ts_headline("english", Message.content, topic,
                                        "MaxWords=60,MinWords=20,StartSel=[,StopSel=]"))
                .join(Message, Message.session_id == DbSession.id)
                .where(DbSession.user_id == uid, DbSession.memory_excluded.is_(False), DbSession.space_id == sp_uuid,
                       DbSession.id != cur_sid, Message.is_active.is_(True), Message.memory_access != "off",
                       Message.role.in_(("user", "model")),
                       Message.search_vector.op("@@")(topic))
                .order_by(func.ts_rank_cd(Message.search_vector, topic, 32).desc(),
                          Message.created_at.desc()).limit(1)
            )).first()
            if hit:
                sid, title, role, passage = hit
                excerpt = " ".join(passage.split())[:500]
                rec_lines.append(f'Matching past chat "{title}" ({role}, historical): {excerpt}')
                ctx["references"].append({
                    "id": str(sid), "kind": "session_digest", "badge": "MATCH",
                    "title": title, "subtitle": excerpt,
                })
        if rec_sessions:
            for s_id, title, summary, *latest in rec_sessions:
                snippet = (summary or "").strip().replace("\n", " ")
                limit = 320 if self.space_id else 120
                if len(snippet) > limit:
                    snippet = snippet[:limit] + "..."
                for label, excerpt in zip(("User", "Assistant"), latest):
                    if excerpt:
                        snippet += f" [{label} excerpt] {' '.join(excerpt.split())}"
                desc_text = snippet if snippet else "Recent discussion"
                rec_lines.append(f'- Chat "{title}": {desc_text}')
                if hit and hit[0] == s_id:
                    continue
                ctx["references"].append({
                    "id": str(s_id),
                    "kind": "session_digest",
                    "badge": "RECENT",
                    "title": title,
                    "subtitle": desc_text
                })
        ctx["recent_digest"] = "\n".join(rec_lines)


async def _progress(session, uid, sp_uuid, allow_history) -> tuple[str, str | None]:
    progress = ""
    progress_rows = await list_space_progress(session, uid, sp_uuid, limit=25)
    latest_progress_topic = progress_rows[0].topic if progress_rows else None
    if progress_rows:
        progress = format_progress_for_prompt(progress_rows, max_items=20, max_chars=2200)
    elif allow_history:
        legacy_lists = (await session.scalars(select(DbSession.learning_progress).where(
            DbSession.user_id == uid, DbSession.space_id == sp_uuid,
            DbSession.memory_excluded.is_(False), DbSession.learning_progress != [],
        ).order_by(DbSession.updated_at.desc()).limit(20))).all()
        merged_legacy: Dict[str, Dict[str, Any]] = {}
        for entries in legacy_lists:
            if not isinstance(entries, list):
                continue
            for entry in entries:
                if not isinstance(entry, dict):
                    continue
                t = str(entry.get("topic") or "").strip()
                if t:
                    merged_legacy.setdefault(t.casefold(), entry)
        if merged_legacy:
            legacy_items = list(merged_legacy.values())[:10]
            latest_progress_topic = str(legacy_items[0].get("topic") or "").strip() or None
            progress = "\n".join(
                f"- [{e.get('level', 'introduced')}] {e['topic']}"
                + (f" | Next: {e['next']}" if e.get("next") else "")
                for e in legacy_items
            )
    return progress, latest_progress_topic
