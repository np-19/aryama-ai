import time
import json
import asyncio
import anyio
import uuid
import logging
import re
from datetime import datetime, timezone
from typing import Dict, Any, List, Optional
from sqlalchemy import select, func

from app.core.config import settings
from app.core.gemini_helper import generate_with_gemini_fallback
from app.db.database import AsyncSessionLocal
from app.db.models import User, UserMemory, Session as DbSession, SessionSummary, Space, SpaceSource, Document, DocumentChunk, Message
from app.services.hybrid_search import topic_query

from app.core.embeddings import get_embedding
from app.services.memory_recall import cache_query_vector, cached_query_vector, confirmed_paraphrase_fact, direct_fact_id, profile, ranked_facts, recall_terms

from app.services.space_progress import format_progress_for_prompt, list_space_progress

from app.orchestrator.turn_state import TurnState


logger = logging.getLogger(__name__)


class TurnContext:
    """Load persisted history, memory and Space evidence for one conversation."""

    session_id: str
    user_id: str | None
    space_id: str | None
    memory_excluded: bool
    turn: TurnState

    async def _load_context_summary(self) -> tuple:
        """(summary, until) for this session; ("", None) when there is none or on error."""
        try:
            sid = uuid.UUID(str(self.session_id))
            async with AsyncSessionLocal() as session:
                row = (
                    await session.execute(
                        select(DbSession.context_summary, DbSession.context_summary_until).where(DbSession.id == sid)
                    )
                ).first()
            if row and row[0] and row[1]:
                return row[0], row[1]
        except Exception as e:
            logger.warning(f"Could not load context summary: {e}")
        return "", None

    async def _save_context_summary(self, summary: str, until: datetime) -> bool:
        try:
            sid = uuid.UUID(str(self.session_id))
            async with AsyncSessionLocal() as session:
                row = (await session.execute(select(DbSession).where(DbSession.id == sid))).scalar_one_or_none()
                if not row:
                    return False
                row.context_summary = summary
                row.context_summary_until = until
                await session.commit()
            return True
        except Exception as e:
            logger.warning(f"Could not save context summary: {e}")
            return False

    async def _build_memory_context(self, prompt: str = "") -> Dict[str, Any]:
        """Read live, ranked facts and eligible history under the account and Space policy."""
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
                prompt = prompt or self.turn.memory_prompt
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
                if topic is not None and vector is None and direct is None and paraphrase_fact is None:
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
                        with anyio.move_on_after(0.65):
                            vector = cache_query_vector(uid, query_text, await get_embedding(query_text))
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
                    progress_rows = await list_space_progress(session, uid, sp_uuid, limit=25)
                    latest_progress_topic = progress_rows[0].topic if progress_rows else None
                    if progress_rows:
                        ctx["space_progress"] = format_progress_for_prompt(progress_rows, max_items=20, max_chars=2200)
                    elif user.memory_history:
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
                            ctx["space_progress"] = "\n".join(
                                f"- [{e.get('level', 'introduced')}] {e['topic']}"
                                + (f" | Next: {e['next']}" if e.get("next") else "")
                                for e in legacy_items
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
                # 3. Recent 4 Sessions Digest (cross-chat continuity).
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
                        ((DbSession.space_id == uuid.UUID(str(self.space_id))) if self.space_id else DbSession.space_id.is_(None)) &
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
        except Exception as e:
            logger.warning("Could not build memory context (%s)", type(e).__name__)

        return ctx

    async def _fetch_space_and_session_context(self) -> Dict[str, Any]:
        """Loads Space instructions, KB settings, source manifest, chunk stats, and session files."""
        ctx: Dict[str, Any] = {
            "space_name": None,
            "space_instruction": "",
            "space_files": [],
            "space_sources": [],
            "session_files": [],
            "session_docs_meta": [],
            "total_ready_chunks": 0,
            "total_ready_chars": 0,
            "pending_sources": [],
            "failed_sources": [],
            "always_search_kb": True,
            "strict_kb_only": False,
        }
        if not self.user_id:
            return ctx
        try:
            uid = uuid.UUID(str(self.user_id))
            preview_subq = (
                select(func.substr(DocumentChunk.chunk_text, 1, 160))
                .where(DocumentChunk.document_id == Document.id)
                .order_by(DocumentChunk.page_number.asc(), DocumentChunk.created_at.asc(), DocumentChunk.id.asc())
                .limit(1)
                .correlate(Document)
                .scalar_subquery()
            )
            async with AsyncSessionLocal() as db:
                if self.space_id:
                    sp_uuid = uuid.UUID(str(self.space_id))
                    sp = (
                        await db.execute(
                            select(Space).where(Space.id == sp_uuid, Space.user_id == uid)
                        )
                    ).scalar_one_or_none()
                    if sp:
                        ctx["space_name"] = sp.name
                        ctx["space_instruction"] = sp.system_instruction or ""
                        ctx["always_search_kb"] = bool(getattr(sp, "always_search_kb", True))
                        ctx["strict_kb_only"] = bool(getattr(sp, "strict_kb_only", False))

                        doc_stats = (await db.execute(
                            select(
                                Document.id,
                                Document.source_id,
                                Document.source_kind,
                                Document.filename,
                                Document.total_pages,
                                func.count(DocumentChunk.id).label("chunks_count"),
                                func.coalesce(func.sum(func.length(DocumentChunk.chunk_text)), 0).label("total_chars"),
                                preview_subq.label("preview"),
                            )
                            .outerjoin(DocumentChunk, DocumentChunk.document_id == Document.id)
                            .where(Document.space_id == sp_uuid, Document.user_id == uid)
                            .group_by(Document.id)
                            .order_by(Document.created_at.desc())
                        )).all()

                        by_source: Dict[str, Dict[str, Any]] = {}
                        space_files: List[str] = []
                        for row in doc_stats:
                            c_count = int(row.chunks_count or 0)
                            c_chars = int(row.total_chars or 0)
                            ctx["total_ready_chunks"] += c_count
                            ctx["total_ready_chars"] += c_chars
                            if row.source_kind == "file":
                                space_files.append(row.filename)
                            if row.source_id:
                                sid_key = str(row.source_id)
                                bucket = by_source.setdefault(sid_key, {
                                    "chunks_count": 0,
                                    "total_pages": 0,
                                    "filenames": [],
                                    "preview": "",
                                })
                                bucket["chunks_count"] += c_count
                                bucket["total_pages"] += int(row.total_pages or 1)
                                bucket["filenames"].append(row.filename)
                                if not bucket["preview"] and row.preview:
                                    bucket["preview"] = " ".join(str(row.preview).split())[:130]
                        ctx["space_files"] = space_files

                        sp_sources = (
                            await db.execute(
                                select(SpaceSource)
                                .where(SpaceSource.space_id == sp_uuid, SpaceSource.user_id == uid)
                                .order_by(SpaceSource.created_at.desc())
                            )
                        ).scalars().all()
                        serialized_sources = []
                        for s in sp_sources:
                            stats = by_source.get(str(s.id), {})
                            s_chunks = int(stats.get("chunks_count") or 0)
                            s_cfg = s.config or {}
                            s_status = s.status
                            if s_status in ("queued", "syncing"):
                                ctx["pending_sources"].append((s.title, s_status))
                            elif s_status == "error" and s_chunks == 0:
                                ctx["failed_sources"].append((s.title, s.error_message or "Indexing failed"))
                            serialized_sources.append({
                                "id": str(s.id),
                                "kind": s.kind,
                                "title": s.title,
                                "status": s_status,
                                "item_count": int(s.item_count or 0),
                                "error_message": s.error_message,
                                "chunks_count": s_chunks,
                                "embedded_chunks": s_cfg.get("embedded_chunks"),
                                "total_pages": int(stats.get("total_pages") or 1),
                                "filenames": stats.get("filenames") or [],
                                "preview": stats.get("preview") or "",
                                "config": s_cfg,
                            })
                        ctx["space_sources"] = serialized_sources

                if self.session_id:
                    sess_uuid = uuid.UUID(str(self.session_id))
                    sess_rows = (await db.execute(
                        select(
                            Document.filename,
                            Document.total_pages,
                            func.count(DocumentChunk.id).label("chunks_count"),
                            func.coalesce(func.sum(func.length(DocumentChunk.chunk_text)), 0).label("total_chars"),
                            preview_subq.label("preview"),
                        )
                        .outerjoin(DocumentChunk, DocumentChunk.document_id == Document.id)
                        .where(Document.session_id == sess_uuid, Document.user_id == uid)
                        .group_by(Document.id)
                        .order_by(Document.created_at.desc())
                    )).all()
                    ctx["session_files"] = [r.filename for r in sess_rows]
                    for r in sess_rows:
                        c_count = int(r.chunks_count or 0)
                        ctx["total_ready_chunks"] += c_count
                        ctx["total_ready_chars"] += int(r.total_chars or 0)
                        ctx["session_docs_meta"].append({
                            "filename": r.filename,
                            "total_pages": int(r.total_pages or 1),
                            "chunks_count": c_count,
                            "preview": " ".join(str(r.preview).split())[:130] if r.preview else "",
                        })
        except Exception as exc:
            logger.warning("Failed to fetch space/session context: %s", exc)
        return ctx

    _SMALL_CORPUS_MAX_CHARS = 14_000
    _OVERVIEW_INTENT_RE = re.compile(
        r"\b(summar(?:ize|y)|overview|key takeaways|main points|highlights|outline|"
        r"what(?:'s| is| are) in|all (?:the )?(?:files|sources|docs|documents)|"
        r"entire (?:file|doc|document|space)|quiz me|flashcards?|study guide|draft an update)\b",
        re.IGNORECASE,
    )
    _PAGE_RANGE_RE = re.compile(r"\b(?:pages?|pp?\.?)\s*(\d{1,4})(?:\s*[-–to]+\s*(\d{1,4}))?\b", re.IGNORECASE)

    @staticmethod
    def _is_trivial_chitchat(prompt: str) -> bool:
        clean = (prompt or "").strip().lower().rstrip("!.?,")
        return clean in {
            "hi", "hello", "hey", "yo", "sup", "thanks", "thank you", "thx",
            "ok", "okay", "cool", "got it", "bye", "goodbye", "good morning",
            "good afternoon", "good evening", "good night",
        }

    @staticmethod
    def _detect_referenced_source(prompt: str, scope_ctx: Dict[str, Any]) -> Optional[str]:
        low = (prompt or "").lower()
        candidates: List[str] = []
        for src in scope_ctx.get("space_sources") or []:
            if src.get("title"):
                candidates.append(str(src["title"]))
            for fname in src.get("filenames") or []:
                candidates.append(str(fname))
        for fname in (scope_ctx.get("space_files") or []) + (scope_ctx.get("session_files") or []):
            candidates.append(str(fname))

        best: Optional[str] = None
        for cand in candidates:
            c = cand.strip()
            if len(c) < 3:
                continue
            c_low = c.lower()
            stem = c_low.rsplit(".", 1)[0] if "." in c_low else c_low
            if c_low in low or (len(stem) >= 4 and re.search(rf"\b{re.escape(stem)}\b", low)):
                if best is None or len(c) > len(best):
                    best = cand
        return best

    @classmethod
    def _detect_page_range(cls, prompt: str) -> tuple[Optional[int], Optional[int]]:
        m = cls._PAGE_RANGE_RE.search(prompt or "")
        if not m:
            return None, None
        start = max(1, int(m.group(1)))
        end = max(start, int(m.group(2))) if m.group(2) else start
        return start, min(end, start + 10)

    @staticmethod
    def _clean_domain_query(prompt: str, chat_history: Optional[List[Dict[str, Any]]]) -> str:
        from app.tools.file_search import _extract_keyword_terms

        clean = (prompt or "").strip()
        terms = _extract_keyword_terms(clean, max_terms=10)
        words = clean.lower().split()
        pronoun_refs = {"it", "they", "their", "them", "this", "that", "these", "those", "above", "same"}
        needs_history = len(terms) <= 2 or any(w.strip(".,?!:;()") in pronoun_refs for w in words)

        if chat_history and needs_history:
            hist_terms: List[str] = []
            seen = {t.lower() for t in terms}
            for msg in reversed(chat_history[-6:]):
                content = msg.get("content") or ""
                if "<AttachedDocument" in content:
                    content = re.sub(r"<AttachedDocument[^>]*>[\s\S]*?</AttachedDocument>", " ", content)
                for t in _extract_keyword_terms(content[:400], max_terms=6):
                    if t.lower() not in seen:
                        seen.add(t.lower())
                        hist_terms.append(t)
                if len(hist_terms) >= 6:
                    break
            terms = (terms + hist_terms)[:10]

        return " ".join(terms) if terms else clean[:200]

    @staticmethod
    async def _rewrite_kb_queries(
        user_prompt: str,
        scope_ctx: Dict[str, Any],
        chat_history: Optional[List[Dict[str, Any]]],
    ) -> Optional[Dict[str, Any]]:
        if not (settings.GEMINI_API_KEY or "").strip():
            return None
        manifest_lines = []
        for s in (scope_ctx.get("space_sources") or [])[:12]:
            preview = f" — {s['preview']}" if s.get("preview") else ""
            manifest_lines.append(f"- {s['title']} ({s['kind']}, {s['status']}){preview}")
        for d in (scope_ctx.get("session_docs_meta") or [])[:6]:
            preview = f" — {d['preview']}" if d.get("preview") else ""
            manifest_lines.append(f"- {d['filename']} (session file){preview}")

        recent_lines = []
        for msg in (chat_history or [])[-4:]:
            role = "User" if msg.get("role") == "user" else "Assistant"
            txt = (msg.get("content") or "").strip()[:200]
            if txt:
                recent_lines.append(f"{role}: {txt}")

        rewrite_prompt = (
            f"Space: {scope_ctx.get('space_name') or 'Session'}\n"
            f"Sources:\n" + ("\n".join(manifest_lines) or "- None") + "\n\n"
            + ("Recent chat:\n" + "\n".join(recent_lines) + "\n\n" if recent_lines else "")
            + f"User message: {user_prompt[:800]}"
        )
        system_msg = (
            "You convert a user message into knowledge-base retrieval queries. "
            "Return STRICT JSON only: "
            '{"intent":"search"|"overview"|"read_doc","queries":["q1","q2"],"document_name":null|"title"}. '
            "Rules: strip conversational filler ('based on uploaded files', 'explain', 'please'); "
            "write 1 to 3 concise keyword/concept queries suitable for hybrid semantic+FTS search; "
            "use intent='overview' for broad summary/quiz/outline requests across sources; "
            "use intent='read_doc' only when the user asks to read/summarize a specific named document."
        )
        try:
            raw = await asyncio.wait_for(
                generate_with_gemini_fallback(
                    contents=rewrite_prompt,
                    system_instruction=system_msg,
                    temperature=0.0,
                    response_mime_type="application/json",
                ),
                timeout=1.8,
            )
            if not raw:
                return None
            parsed = json.loads(raw)
            if not isinstance(parsed, dict):
                return None
            intent = parsed.get("intent")
            if intent not in ("search", "overview", "read_doc"):
                intent = "search"
            queries = [
                str(q).strip()[:160]
                for q in (parsed.get("queries") or [])
                if isinstance(q, str) and q.strip()
            ][:3]
            doc_name = parsed.get("document_name")
            if not isinstance(doc_name, str) or not doc_name.strip():
                doc_name = None
            return {"intent": intent, "queries": queries, "document_name": doc_name}
        except Exception:
            return None

    async def _plan_kb_preretrieval(
        self,
        user_prompt: str,
        chat_history: Optional[List[Dict[str, Any]]],
        scope_ctx: Dict[str, Any],
    ) -> Dict[str, Any]:
        from app.tools.file_search import _extract_keyword_terms

        total_chars = int(scope_ctx.get("total_ready_chars") or 0)
        total_chunks = int(scope_ctx.get("total_ready_chunks") or 0)
        if 0 < total_chars <= self._SMALL_CORPUS_MAX_CHARS and total_chunks > 0:
            return {"mode": "full_context", "queries": [], "document_name": None, "page_start": None, "page_end": None}

        doc_name = self._detect_referenced_source(user_prompt, scope_ctx)
        page_start, page_end = self._detect_page_range(user_prompt)
        if page_start is not None:
            return {
                "mode": "read_pages",
                "queries": [],
                "document_name": doc_name,
                "page_start": page_start,
                "page_end": page_end,
            }

        domain_terms = _extract_keyword_terms(user_prompt, max_terms=10)
        cleaned_query = self._clean_domain_query(user_prompt, chat_history)
        if self._OVERVIEW_INTENT_RE.search(user_prompt or "") or len(domain_terms) <= 1:
            return {
                "mode": "overview",
                "queries": [cleaned_query] if len(domain_terms) >= 1 and cleaned_query else [],
                "document_name": doc_name,
                "page_start": None,
                "page_end": None,
            }

        words = (user_prompt or "").split()
        pronoun_refs = {"it", "they", "their", "them", "this", "that", "these", "those", "above", "same"}
        should_rewrite = (
            total_chars > self._SMALL_CORPUS_MAX_CHARS
            and (len(words) >= 5 or any(w.strip(".,?!:;()").lower() in pronoun_refs for w in words))
        )
        if should_rewrite:
            rewritten = await self._rewrite_kb_queries(user_prompt, scope_ctx, chat_history)
            if rewritten:
                if rewritten["intent"] == "overview":
                    return {
                        "mode": "overview",
                        "queries": rewritten["queries"][:1] or ([cleaned_query] if cleaned_query else []),
                        "document_name": rewritten["document_name"] or doc_name,
                        "page_start": None,
                        "page_end": None,
                    }
                if rewritten["intent"] == "read_doc" and (rewritten["document_name"] or doc_name):
                    return {
                        "mode": "overview",
                        "queries": rewritten["queries"][:1],
                        "document_name": rewritten["document_name"] or doc_name,
                        "page_start": None,
                        "page_end": None,
                    }
                if rewritten["queries"]:
                    return {
                        "mode": "search",
                        "queries": rewritten["queries"],
                        "document_name": rewritten["document_name"] or doc_name,
                        "page_start": None,
                        "page_end": None,
                    }

        return {
            "mode": "search",
            "queries": [cleaned_query or (user_prompt or "").strip()[:200]],
            "document_name": doc_name,
            "page_start": None,
            "page_end": None,
        }

    async def _prefetch(self, user_prompt, chat_history, scope_ctx, strict_kb_only):
        turn_executed_tools = self.turn.tools
        from app.tools.file_search import load_scoped_chunks, sample_overview_chunks, search_knowledge_base

        plan = await self._plan_kb_preretrieval(user_prompt, chat_history, scope_ctx)
        prefetch_top_k = 8 if strict_kb_only else 6
        prefetch_args: Dict[str, Any] = {
            "query": ", ".join(plan["queries"]) if plan["queries"] else plan["mode"],
            "top_k": prefetch_top_k,
            "mode": plan["mode"],
        }
        if plan.get("document_name"):
            prefetch_args["document_name"] = plan["document_name"]
        yield {'type': 'tool_start', 'tool': 'search_knowledge_base', 'args': prefetch_args}
        prefetch_start = time.perf_counter()
        try:
            async with AsyncSessionLocal() as prefetch_db:
                mode_name = plan["mode"]
                if mode_name == "full_context":
                    prefetch_res = await load_scoped_chunks(
                        prefetch_db,
                        user_id=self.user_id,
                        session_id=self.session_id,
                        space_id=self.space_id,
                        max_chunks=24,
                        max_total_chars=self._SMALL_CORPUS_MAX_CHARS,
                    )
                elif mode_name == "read_pages":
                    prefetch_res = await load_scoped_chunks(
                        prefetch_db,
                        user_id=self.user_id,
                        session_id=self.session_id,
                        space_id=self.space_id,
                        document_name=plan.get("document_name"),
                        page_start=plan.get("page_start"),
                        page_end=plan.get("page_end"),
                        max_chunks=prefetch_top_k,
                    )
                elif mode_name == "overview":
                    if plan.get("document_name"):
                        prefetch_res = await load_scoped_chunks(
                            prefetch_db,
                            user_id=self.user_id,
                            session_id=self.session_id,
                            space_id=self.space_id,
                            document_name=plan["document_name"],
                            max_chunks=prefetch_top_k,
                        )
                    else:
                        prefetch_res = await sample_overview_chunks(
                            prefetch_db,
                            user_id=self.user_id,
                            session_id=self.session_id,
                            space_id=self.space_id,
                            max_chunks=prefetch_top_k,
                        )
                    if plan["queries"]:
                        extra = await search_knowledge_base(
                            query=plan["queries"][0],
                            top_k=prefetch_top_k,
                            document_name=plan.get("document_name"),
                            db=prefetch_db,
                            user_id=self.user_id,
                            session_id=self.session_id,
                            space_id=self.space_id,
                        )
                        seen_keys = {
                            (r.get("document"), r.get("page"), (r.get("content") or "")[:80])
                            for r in prefetch_res if isinstance(r, dict)
                        }
                        for hit in extra or []:
                            if isinstance(hit, dict) and hit.get("document") and hit.get("content"):
                                k = (hit.get("document"), hit.get("page"), hit["content"][:80])
                                if k not in seen_keys and len(prefetch_res) < prefetch_top_k:
                                    seen_keys.add(k)
                                    prefetch_res.append(hit)
                else:
                    queries = plan["queries"] or [user_prompt.strip()]
                    per_query_lists: List[List[Dict[str, Any]]] = []
                    for q in queries[:3]:
                        res = await search_knowledge_base(
                            query=q,
                            top_k=prefetch_top_k,
                            document_name=plan.get("document_name"),
                            db=prefetch_db,
                            user_id=self.user_id,
                            session_id=self.session_id,
                            space_id=self.space_id,
                        )
                        hits = [r for r in (res or []) if isinstance(r, dict) and r.get("document") and r.get("content")]
                        if not hits and plan.get("document_name"):
                            res = await search_knowledge_base(
                                query=q,
                                top_k=prefetch_top_k,
                                db=prefetch_db,
                                user_id=self.user_id,
                                session_id=self.session_id,
                                space_id=self.space_id,
                            )
                            hits = [r for r in (res or []) if isinstance(r, dict) and r.get("document") and r.get("content")]
                        if hits:
                            per_query_lists.append(hits)
                    if len(per_query_lists) == 1:
                        prefetch_res = per_query_lists[0][:prefetch_top_k]
                    elif per_query_lists:
                        fused_q: List[Dict[str, Any]] = []
                        seen_keys = set()
                        max_len = max(len(lst) for lst in per_query_lists)
                        for idx in range(max_len):
                            for lst in per_query_lists:
                                if idx < len(lst):
                                    hit = lst[idx]
                                    k = (hit.get("document"), hit.get("page"), (hit.get("content") or "")[:80])
                                    if k not in seen_keys:
                                        seen_keys.add(k)
                                        fused_q.append(hit)
                                        if len(fused_q) >= prefetch_top_k:
                                            break
                            if len(fused_q) >= prefetch_top_k:
                                break
                        prefetch_res = fused_q
                    else:
                        prefetch_res = [{"message": f"No direct hits for {queries}."}]
        except Exception as pf_err:
            prefetch_res = [{"error": f"Pre-retrieval failed: {str(pf_err)}"}]

        prefetch_ms = round((time.perf_counter() - prefetch_start) * 1000, 1)
        prefetch_has_error = any(isinstance(r, dict) and r.get("error") for r in (prefetch_res or []))
        turn_executed_tools.append({
            "name": "search_knowledge_base",
            "tool": "search_knowledge_base",
            "engine": None,
            "args": prefetch_args,
            "result": prefetch_res,
            "duration_ms": prefetch_ms,
            "status": "error" if prefetch_has_error else "success",
        })
        yield {'type': 'tool_end', 'tool': 'search_knowledge_base', 'engine': None, 'result': prefetch_res, 'duration_ms': prefetch_ms, 'error': prefetch_has_error}

        valid_hits = [
            r for r in (prefetch_res or [])
            if isinstance(r, dict) and r.get("document") and r.get("content")
        ]
        if valid_hits:
            hit_blocks = []
            for h in valid_hits:
                sk = h.get("source_kind")
                if sk == "github_file":
                    line_range = (
                        f"#L{h['start_line']}-L{h['end_line']}"
                        if h.get("start_line") and h.get("end_line") else ""
                    )
                    header = f"[GitHub: {h.get('path') or h['document']}{line_range}]({h.get('url') or ''})"
                elif sk in ("github_issue", "github_pr"):
                    header = f"[GitHub: {h['document']}]({h.get('url') or ''})"
                elif sk == "url":
                    header = f"[Source: {h['document']}]({h.get('url') or ''})"
                elif sk == "note":
                    header = f"[Note: {h['document']}]"
                else:
                    ocr_tag = " (OCR)" if h.get("ocr_used") else ""
                    header = f"[Document: {h['document']}, Page: {h.get('page', 1)}{ocr_tag}]"
                hit_blocks.append(f"{header}\n{h['content']}")
            formatted_hits = "\n\n".join(hit_blocks)
            self.turn.passages = (
                "\n<PreRetrievedKnowledgeBasePassages>\n"
                f"{formatted_hits}\n"
                "</PreRetrievedKnowledgeBasePassages>\n"
            )
        else:
            pending_sources = scope_ctx.get("pending_sources") or []
            total_ready = int(scope_ctx.get("total_ready_chunks") or 0)
            if pending_sources and total_ready == 0:
                pending_names = ", ".join(title for title, _ in pending_sources)
                self.turn.passages = (
                    "\n<PreRetrievedKnowledgeBasePassages>\n"
                    f"Attached Space sources ({pending_names}) are still indexing (queued/syncing), "
                    "so no searchable chunks are ready yet. Inform the user that indexing is still in progress.\n"
                    "</PreRetrievedKnowledgeBasePassages>\n"
                )
            else:
                self.turn.passages = (
                    "\n<PreRetrievedKnowledgeBasePassages>\n"
                    f"Automatic pre-retrieval for {plan['queries'] or [user_prompt]} returned no direct hits, "
                    "but this Space has indexed sources listed in <SpaceContext>. Call 'search_knowledge_base' "
                    "with different keywords or 'read_space_source' to inspect the relevant source before "
                    "concluding information is missing.\n"
                    "</PreRetrievedKnowledgeBasePassages>\n"
                )
