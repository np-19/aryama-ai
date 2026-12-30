import re
import uuid
from datetime import datetime, timezone
from typing import Optional, Dict, Any, List, Literal
from pydantic import BaseModel, Field
from sqlalchemy import or_, select, text, func, desc
from sqlalchemy.ext.asyncio import AsyncSession
from app.orchestrator.registry import tool_registry
from app.db.models import UserMemory, Message, Session, SessionSummary, EpisodeSummary, Space
from app.core.embeddings import get_embedding
from app.services.memory_service import (
    save_fact_fast,
    delete_memory_with_tombstone
)

from app.services.hybrid_search import rrf_merge, is_symbol_heavy_query
from app.services.memory_recall import MIN_SEMANTIC_SIMILARITY, cache_query_vector, cached_query_vector, recall_terms

class RememberFactInput(BaseModel):
    fact: str = Field(max_length=500, description="One fact, e.g. 'Prefers Python over Java'.")
    category: Literal["preference", "background", "constraint", "identity", "project"] = Field(default="preference")
    scope: Literal["global", "space"] = Field(default="space", description="Keep Space facts local. Global requires applies_across_spaces=true.")
    applies_across_spaces: bool = Field(default=False, description="True only for clearly universal personal facts or preferences. Never for subject knowledge, goals or project details.")
    ttl_days: Optional[int] = Field(default=None, description="Days to keep it. Omit for permanent.")
    user_asked: bool = Field(default=False, description="True only if the user explicitly asked you to remember it.")

class ForgetFactInput(BaseModel):
    memory_id: str = Field(description="memory_id from search_memories.")

class SearchConversationsInput(BaseModel):
    query: str = Field(description="Keywords or error codes.")

class SearchMemoriesInput(BaseModel):
    query: str = Field(description="What to look for.")
    scope: Literal["current", "global", "space"] = Field(default="current", description="current: global plus this Space.")
    top_k: int = Field(default=8, ge=1, le=15)

@tool_registry.register(
    name="remember_fact",
    scope="memory",
    description="Save a lasting fact, preference or constraint about the user to long-term memory.",
    parameters_model=RememberFactInput,
    is_safe=True,
    timeout_seconds=5.0
)
async def remember_fact(
    fact: str,
    category: str = "preference",
    scope: str = "space",
    applies_across_spaces: bool = False,
    ttl_days: Optional[int] = None,
    user_asked: bool = False,
    db: Optional[AsyncSession] = None,
    user_id: Optional[str] = None,
    session_id: Optional[str] = None,
    space_id: Optional[str] = None,
    source_message: str = "",
    **kwargs
) -> Dict[str, Any]:
    if not db or not user_id:
        return {"error": "Database session and authenticated user required."}
    fact = (fact or "").strip()
    if not fact or len(fact) > 500:
        return {"error": "Memory facts must contain 1–500 characters."}

    try:
        explicit = user_asked is True
        if not kwargs.get("allow_learning", True) and not explicit:
            return {"status": "LEARNING_DISABLED"}
        share = scope == "global" and applies_across_spaces is True and category != "project"
        if space_id and share and not kwargs.get("allow_share", False):
            return {"status": "SHARING_DISABLED", "error": "Ask the user to enable global sharing or save locally."}
        target_space_id = None if share else space_id
        source_type = "explicit" if explicit else "inferred"
        if ttl_days is not None and (type(ttl_days) is not int or not 1 <= ttl_days <= 36500):
            return {"error": "Invalid expiration."}
        res = await save_fact_fast(
            db=db,
            user_id=user_id,
            fact=fact,
            category=category,
            space_id=target_space_id,
            session_id=session_id,
            source_type=source_type,
            message_ids=[str(kwargs["prompt_id"])] if kwargs.get("prompt_id") else [],
            ttl_days=ttl_days,
        )

        return res
    except Exception as e:
        return {"error": f"Failed to save memory: {str(e)}"}

@tool_registry.register(
    name="forget_fact",
    scope="memory",
    description="Permanently delete a saved memory. Only when the user explicitly asks you to forget something.",
    parameters_model=ForgetFactInput,
    is_safe=False,
    timeout_seconds=5.0
)
async def forget_fact(
    memory_id: str,
    db: Optional[AsyncSession] = None,
    user_id: Optional[str] = None,
    session_id: Optional[str] = None,
    **kwargs
) -> Dict[str, Any]:
    if not db or not user_id:
        return {"error": "Database session and authenticated user required."}
        
    try:
        if kwargs.get("space_only") and not await db.scalar(select(UserMemory.id).where(
            UserMemory.id == uuid.UUID(str(memory_id)), UserMemory.user_id == uuid.UUID(str(user_id)),
            UserMemory.space_id == uuid.UUID(str(kwargs.get("space_id"))))):
            return {"error": "Memory not available in this Space."}
        success = await delete_memory_with_tombstone(db=db, user_id=user_id, memory_id=memory_id,
            tombstone_ttl_days=None, forget_everywhere=not kwargs.get("space_only", False))
        if success:
            return {"status": "ERASED", "memory_id": memory_id}
        return {"error": f"Memory {memory_id} not found."}
    except Exception as e:
        return {"error": f"Failed to deactivate memory: {str(e)}"}

@tool_registry.register(
    name="search_memories",
    scope="memory",
    description="Search the user's saved facts and preferences.",
    parameters_model=SearchMemoriesInput,
    is_safe=True,
    timeout_seconds=5.0
)
async def search_memories(
    query: str,
    scope: str = "current",
    top_k: int = 8,
    db: Optional[AsyncSession] = None,
    user_id: Optional[str] = None,
    space_id: Optional[str] = None,
    **kwargs
) -> List[Dict[str, Any]]:
    if not db or not user_id:
        return [{"message": "Database session and authenticated user required."}]

    try:
        uid = uuid.UUID(str(user_id))
        sp_uuid = uuid.UUID(str(space_id)) if space_id else None
        now = datetime.now(timezone.utc)

        base_filter = (
            (UserMemory.user_id == uid) &
            (UserMemory.status == "active") &
            (UserMemory.is_active == True) &
            ((UserMemory.expires_at.is_(None)) | (UserMemory.expires_at > now))
        )
        if kwargs.get("space_only"):
            scope = "space"
        if scope == "global":
            base_filter = base_filter & (UserMemory.space_id.is_(None))
        elif scope == "space":
            if sp_uuid:
                base_filter = base_filter & (UserMemory.space_id == sp_uuid)
            else:
                return [{"message": "A Space must be active to search Space memories."}]
        else:
            if sp_uuid:
                base_filter = base_filter & ((UserMemory.space_id == sp_uuid) | (UserMemory.space_id.is_(None)))
            else:
                base_filter = base_filter & UserMemory.space_id.is_(None)

        subject, topic = recall_terms(query)
        query_emb = cached_query_vector(uid, subject)
        if query_emb is None:
            query_emb = cache_query_vector(uid, subject, await get_embedding(subject))
        vec_items = []
        if query_emb:
            try:
                await db.execute(text("SET LOCAL hnsw.iterative_scan = relaxed_order;"))
            except Exception:
                pass
            dist_expr = UserMemory.embedding.cosine_distance(query_emb)
            vec_stmt = (
                select(UserMemory, dist_expr.label("distance"))
                .where(base_filter & (UserMemory.embedding.isnot(None)) & (dist_expr <= 1 - MIN_SEMANTIC_SIMILARITY))
                .order_by(dist_expr.asc())
                .limit(top_k * 2)
            )
            v_res = await db.execute(vec_stmt)
            vec_items = [r[0] for r in v_res.all()]

        # FTS Branch
        fts_items = []
        clean_q = (query or "").strip()
        if clean_q:
            fts_tsquery = (
                func.websearch_to_tsquery("english", clean_q)
                .op("||")(func.websearch_to_tsquery("simple", clean_q))
            )
            if topic is not None:
                fts_tsquery = fts_tsquery.op("||")(topic)
            fts_stmt = (
                select(UserMemory)
                .where(
                    base_filter &
                    (UserMemory.search_vector.op("@@")(fts_tsquery))
                )
                .order_by(desc(UserMemory.is_locked), desc(UserMemory.updated_at))
                .limit(top_k * 2)
            )
            try:
                f_res = await db.execute(fts_stmt)
                fts_items = f_res.scalars().all()
            except Exception:
                pass

        # Fuse with RRF
        is_sym = is_symbol_heavy_query(query)
        w_fts = 1.5 if is_sym else 0.9
        w_vec = 0.8 if is_sym else 1.3

        fused = rrf_merge(
            vec_items=vec_items,
            fts_items=fts_items,
            key_fn=lambda m: str(m.id),
            w_vec=w_vec,
            w_fts=w_fts,
            top_k=top_k
        )

        results = []
        for item in fused:
            m: UserMemory = item["vec_item"] or item["fts_item"]
            results.append({
                "memory_id": str(m.id),
                "fact": m.fact_content,
                "category": m.category,
                "scope": "space" if m.space_id else "global",
                "is_locked": bool(m.is_locked),
                "last_confirmed_at": m.last_confirmed_at.isoformat() if m.last_confirmed_at else None
            })

        return results
    except Exception as e:
        return [{"error": f"Memory search error: {str(e)}"}]

_STOPWORDS = {
    "the", "and", "for", "are", "but", "not", "you", "all", "can", "had", "her",
    "was", "one", "our", "out", "get", "has", "him", "his", "how", "its", "may",
    "new", "now", "see", "two", "way", "who", "did", "about", "what", "when",
    "where", "which", "remember", "asking", "asked", "past", "chat", "chats",
    "previous", "conversation", "conversations", "earlier", "session", "sessions",
    "tell", "discussed", "discuss", "know", "me", "my", "we", "that", "this",
    "with", "from", "have", "been", "were", "your", "there", "their", "into",
}

def _extract_search_tokens(query: str) -> List[str]:
    tokens = []
    seen = set()
    for tok in re.findall(r"[a-zA-Z0-9_\-\.]{2,}", (query or "").lower()):
        if tok not in _STOPWORDS and tok not in seen:
            seen.add(tok)
            tokens.append(tok)
    return tokens[:8]

@tool_registry.register(
    name="search_past_conversations",
    scope="history",
    description=(
        "Search earlier chats for past topics, decisions or discussions."
    ),
    parameters_model=SearchConversationsInput,
    is_safe=True,
    timeout_seconds=6.0
)
async def search_past_conversations(
    query: str,
    db: Optional[AsyncSession] = None,
    user_id: Optional[str] = None,
    session_id: Optional[str] = None,
    space_id: Optional[str] = None,
    **kwargs
) -> List[Dict[str, Any]]:
    if not db or not user_id:
        return [{"message": "Database session required."}]

    try:
        current_sid = None
        if session_id:
            try:
                current_sid = uuid.UUID(str(session_id))
            except Exception:
                current_sid = None
        uid = uuid.UUID(str(user_id))
        active_space_id = uuid.UUID(str(space_id)) if space_id else None
        scope_session_filter = (
            (Session.space_id == active_space_id) & (Session.user_id == uid) &
            Session.memory_excluded.is_(False)
        )

        clean_q = (query or "").strip()
        tokens = _extract_search_tokens(clean_q)
        query_emb = await get_embedding(clean_q)

        # 1. Branch A: Semantic Vector search across EpisodeSummary (and SessionSummary fallback)
        vec_hits = []
        if query_emb:
            try:
                await db.execute(text("SET LOCAL hnsw.iterative_scan = relaxed_order;"))
            except Exception:
                pass

            # Episode summaries
            ep_dist = EpisodeSummary.embedding.cosine_distance(query_emb)
            ep_stmt = (
                select(
                    EpisodeSummary.session_id,
                    EpisodeSummary.summary_content,
                    EpisodeSummary.start_turn_seq,
                    EpisodeSummary.end_turn_seq,
                    Session.title,
                    ep_dist.label("distance")
                )
                .join(Session, EpisodeSummary.session_id == Session.id)
                .where(
                    (EpisodeSummary.user_id == uid) &
                    scope_session_filter &
                    ((Session.id != current_sid) if current_sid else True) &
                    (EpisodeSummary.embedding.isnot(None)) &
                    (ep_dist < 0.62)
                )
                .order_by(ep_dist.asc())
                .limit(10)
            )
            ep_rows = (await db.execute(ep_stmt)).all()
            for r in ep_rows:
                vec_hits.append({
                    "session_id": str(r.session_id),
                    "title": r.title,
                    "summary_content": r.summary_content,
                    "start_turn_seq": r.start_turn_seq,
                    "end_turn_seq": r.end_turn_seq,
                    "distance": float(r.distance)
                })

            # Session summaries fallback/supplement
            sum_dist = SessionSummary.embedding.cosine_distance(query_emb)
            sum_stmt = (
                select(
                    SessionSummary.session_id,
                    SessionSummary.summary_content,
                    Session.title,
                    sum_dist.label("distance")
                )
                .join(Session, SessionSummary.session_id == Session.id)
                .where(
                    (SessionSummary.user_id == uid) &
                    scope_session_filter &
                    ((Session.id != current_sid) if current_sid else True) &
                    (SessionSummary.embedding.isnot(None)) &
                    (sum_dist < 0.60)
                )
                .order_by(sum_dist.asc())
                .limit(10)
            )
            sum_rows = (await db.execute(sum_stmt)).all()
            existing_sids = {v["session_id"] for v in vec_hits}
            for sr in sum_rows:
                sid_str = str(sr.session_id)
                if sid_str not in existing_sids:
                    vec_hits.append({
                        "session_id": sid_str,
                        "title": sr.title,
                        "summary_content": sr.summary_content,
                        "start_turn_seq": 1,
                        "end_turn_seq": 20,
                        "distance": float(sr.distance)
                    })
            vec_hits.sort(key=lambda item: item["distance"])

        # 2. Branch B: Lexical Full-Text Search across Messages (GIN + ts_rank_cd)
        fts_hits = []
        if clean_q:
            # Use websearch_to_tsquery or simple ilike fallback
            try:
                msg_tsquery = (
                    func.websearch_to_tsquery("english", clean_q)
                    .op("||")(func.websearch_to_tsquery("simple", clean_q))
                )
                fts_stmt = (
                    select(
                        Message.session_id,
                        Message.id.label("message_id"),
                        Message.turn_seq,
                        Message.content,
                        Message.role,
                        Session.title,
                        func.ts_rank_cd(
                            Message.search_vector,
                            msg_tsquery,
                            32
                        ).label("fts_rank")
                    )
                    .join(Session, Message.session_id == Session.id)
                    .where(
                        (Session.user_id == uid) &
                        scope_session_filter &
                        ((Session.id != current_sid) if current_sid else True) &
                        (Message.is_active.is_(True)) & (Message.memory_access != "off") &
                        (Message.search_vector.op("@@")(msg_tsquery))
                    )
                    .order_by(desc("fts_rank"))
                    .limit(15)
                )
                fts_rows = (await db.execute(fts_stmt)).all()
                for fr in fts_rows:
                    fts_hits.append({
                        "session_id": str(fr.session_id),
                        "message_id": str(fr.message_id),
                        "turn_seq": fr.turn_seq,
                        "content": fr.content,
                        "role": fr.role,
                        "title": fr.title,
                        "fts_rank": float(fr.fts_rank)
                    })
            except Exception:
                pass

        # If zero FTS hits from tsquery and query contains code/symbols, try ilike token match
        if not fts_hits and tokens:
            kw_clauses = [Message.content.ilike(f"%{clean_q}%")]
            for tok in tokens:
                kw_clauses.append(Message.content.ilike(f"%{tok}%"))
            ilike_stmt = (
                select(
                    Message.session_id,
                    Message.id.label("message_id"),
                    Message.turn_seq,
                    Message.content,
                    Message.role,
                    Session.title
                )
                .join(Session, Message.session_id == Session.id)
                .where(
                    (Session.user_id == uid) &
                    scope_session_filter &
                    ((Session.id != current_sid) if current_sid else True) &
                    (Message.is_active.is_(True)) & (Message.memory_access != "off") &
                    or_(*kw_clauses)
                )
                .order_by(desc(Message.created_at))
                .limit(10)
            )
            il_rows = (await db.execute(ilike_stmt)).all()
            for ir in il_rows:
                fts_hits.append({
                    "session_id": str(ir.session_id),
                    "message_id": str(ir.message_id),
                    "turn_seq": ir.turn_seq,
                    "content": ir.content,
                    "role": ir.role,
                    "title": ir.title,
                    "fts_rank": 1.0
                })

        # 3. Fuse via Reciprocal Rank Fusion
        is_sym = is_symbol_heavy_query(clean_q)
        w_fts = 1.5 if is_sym else 0.9
        w_vec = 0.8 if is_sym else 1.3

        fused = rrf_merge(
            vec_items=vec_hits,
            fts_items=fts_hits,
            key_fn=lambda x: x["session_id"],
            w_vec=w_vec,
            w_fts=w_fts,
            top_k=4
        )

        if not fused:
            return [{"message": f"No past conversations found matching '{query}'."}]

        # 4. Context Hydration: return summary + neighbor verbatim messages
        results = []
        for item in fused:
            sid_str = item["key"]
            sid_uuid = uuid.UUID(sid_str)
            title = (item["vec_item"] or item["fts_item"] or {}).get("title") or "Past Chat"
            summary_text = (item["vec_item"] or {}).get("summary_content")

            # If no summary was found via vector, fetch latest session summary or title
            if not summary_text:
                sum_q = await db.scalar(
                    select(SessionSummary.summary_content).join(Session, SessionSummary.session_id == Session.id).where(
                        (SessionSummary.session_id == sid_uuid) & (Session.user_id == uid) & scope_session_filter
                    )
                )
                summary_text = sum_q or f"Discussion about {title}"

            # Hydrate verbatim excerpts if FTS matched a specific turn
            excerpts = []
            matched_msg = item.get("fts_item")
            if matched_msg and matched_msg.get("turn_seq"):
                t_seq = matched_msg["turn_seq"]
                n_stmt = (
                    select(Message.role, Message.content)
                    .where(
                        (Message.session_id == sid_uuid) &
                        (Message.is_active.is_(True)) & (Message.memory_access != "off") &
                        (Message.turn_seq.between(max(1, t_seq - 1), t_seq + 1))
                    )
                    .order_by(Message.created_at.asc())
                )
                n_rows = (await db.execute(n_stmt)).all()
                for nr in n_rows:
                    role_label = "User" if nr.role == "user" else "Assistant"
                    snippet = (nr.content or "")[:350]
                    excerpts.append(f"{role_label}: {snippet}")
            elif matched_msg and matched_msg.get("content"):
                role_label = "User" if matched_msg.get("role") == "user" else "Assistant"
                excerpts.append(f"{role_label}: {matched_msg['content'][:350]}")

            res_entry = {
                "session_title": title,
                "type": "episodic_summary",
                "content": summary_text,
            }
            if excerpts:
                res_entry["excerpts"] = excerpts
            results.append(res_entry)

        return results[:3]
    except Exception as e:
        return [{"error": f"Historical search error: {str(e)}"}]
