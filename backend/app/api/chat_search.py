import uuid
import asyncio

from typing import Optional
from fastapi import APIRouter, Depends, Query
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import desc, func, select, text

from app.db.database import get_db
from app.db.chat_history import session_scope, visible_chat_session
from app.db.models import Session as DbSession, Message, User, SessionSummary, EpisodeSummary, Space
from app.services.hybrid_search import rrf_merge, is_symbol_heavy_query
from app.core.embeddings import get_embedding
from app.api.auth import get_current_user_optional

router = APIRouter()

def _format_search_snippet(content: str, clean_query: str, role: str) -> str:
    idx = (content or "").lower().find(clean_query.lower())
    if idx != -1:
        start = max(0, idx - 45)
        end = min(len(content), idx + len(clean_query) + 75)
        snippet_text = content[start:end].replace("\n", " ").strip()
        if start > 0:
            snippet_text = "..." + snippet_text
        if end < len(content):
            snippet_text = snippet_text + "..."
    else:
        snippet_text = (content or "")[:120].replace("\n", " ").strip()
        if len(content or "") > 120:
            snippet_text += "..."
    role_label = "You" if role == "user" else "Assistant"
    return f'{role_label}: "{snippet_text}"'


@router.get("/search")
async def search_conversations(
    q: str = Query(..., min_length=1, max_length=200, description="Search query across conversation history"),
    limit: int = Query(default=10, ge=1, le=50),
    space_id: Optional[uuid.UUID] = Query(default=None, description="Restrict the search to chats in this Space"),
    quick_only: bool = Query(default=False, description="Restrict the search to Quick Chats (outside any Space)"),
    current_user: Optional[User] = Depends(get_current_user_optional),
    db: AsyncSession = Depends(get_db)
):
    """
    Hybrid RRF conversation search (Command Palette / Cmd+K):
    1. Lexical branch: Session title ILIKE + PostgreSQL GIN TSVector full-text search (ts_rank_cd) + ILIKE fallback on Messages.
    2. Semantic branch: pgvector HNSW cosine distance across EpisodeSummary and SessionSummary.
    3. Reciprocal Rank Fusion (RRF, k=60) with dynamic skew for symbol/code-heavy queries.
    """
    if not current_user:
        return []

    clean_query = q.strip()
    if not clean_query:
        return []

    visible_scope = visible_chat_session(current_user.id, space_id=space_id, quick_only=quick_only)
    row_scope = session_scope(current_user.id, space_id=space_id, quick_only=quick_only)

    escaped_query = clean_query.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")

    # 1. Exact title matches
    title_stmt = (
        select(DbSession)
        .where(
            visible_scope &
            (DbSession.title.ilike(f"%{escaped_query}%"))
        )
        .order_by(desc(DbSession.updated_at))
        .limit(limit)
    )
    title_sessions = (await db.execute(title_stmt)).scalars().all()
    title_map = {
        str(s.id): {
            "session_id": str(s.id),
            "title": s.title or "Untitled session",
            "updated_at": (s.updated_at or s.created_at).isoformat(),
        }
        for s in title_sessions
    }

    # 2. Lexical FTS Branch (GIN search_vector + ILIKE supplement for exact/partial tokens)
    fts_by_sid = {}
    fts_items = []
    try:
        msg_tsquery = (
            func.websearch_to_tsquery("english", clean_query)
            .op("||")(func.websearch_to_tsquery("simple", clean_query))
        )
        fts_stmt = (
            select(
                Message.session_id,
                Message.id.label("message_id"),
                Message.is_active,
                Message.content,
                Message.role,
                DbSession.title.label("session_title"),
                DbSession.updated_at.label("session_updated_at"),
                DbSession.created_at.label("session_created_at"),
                func.ts_rank_cd(Message.search_vector, msg_tsquery, 32).label("fts_rank"),
            )
            .join(DbSession, Message.session_id == DbSession.id)
            .where(
                row_scope &
                (Message.search_vector.op("@@")(msg_tsquery))
            )
            .order_by(desc("fts_rank"), desc(Message.is_active), desc(Message.created_at))
            .limit(limit * 3)
        )
        for r in (await db.execute(fts_stmt)).all():
            s_id = str(r.session_id)
            if s_id not in fts_by_sid:
                entry = {
                    "session_id": s_id,
                    "title": r.session_title or "Untitled session",
                    "snippet": _format_search_snippet(r.content or "", clean_query, r.role),
                    "role": r.role,
                    # Set when the match is in a version not being viewed: opening it switches there.
                    "version_id": None if r.is_active else str(r.message_id),
                    "updated_at": (r.session_updated_at or r.session_created_at).isoformat(),
                }
                fts_by_sid[s_id] = entry
                fts_items.append(entry)
    except Exception:
        pass

    # Exact substring supplement (captures symbols, partial tokens, or single punctuation queries)
    if len(fts_items) < limit * 2:
        try:
            ilike_stmt = (
                select(
                    Message.session_id,
                    Message.id.label("message_id"),
                    Message.is_active,
                    Message.content,
                    Message.role,
                    DbSession.title.label("session_title"),
                    DbSession.updated_at.label("session_updated_at"),
                    DbSession.created_at.label("session_created_at"),
                )
                .join(DbSession, Message.session_id == DbSession.id)
                .where(
                    row_scope &
                    (Message.content.ilike(f"%{escaped_query}%"))
                )
                .order_by(desc(Message.is_active), desc(Message.created_at))
                .limit(limit * 3)
            )
            for r in (await db.execute(ilike_stmt)).all():
                s_id = str(r.session_id)
                if s_id not in fts_by_sid:
                    entry = {
                        "session_id": s_id,
                        "title": r.session_title or "Untitled session",
                        "snippet": _format_search_snippet(r.content or "", clean_query, r.role),
                        "role": r.role,
                        # Set when the match is in a version not being viewed: opening it switches there.
                        "version_id": None if r.is_active else str(r.message_id),
                        "updated_at": (r.session_updated_at or r.session_created_at).isoformat(),
                    }
                    fts_by_sid[s_id] = entry
                    fts_items.append(entry)
        except Exception:
            pass

    # 3. Semantic Vector Branch (EpisodeSummary HNSW + SessionSummary HNSW)
    vec_by_sid = {}
    try:
        query_emb = await asyncio.wait_for(get_embedding(clean_query), timeout=6.0)
    except Exception:
        query_emb = None

    if query_emb:
        try:
            await db.execute(text("SET LOCAL hnsw.iterative_scan = relaxed_order;"))
        except Exception:
            pass

        try:
            ep_dist = EpisodeSummary.embedding.cosine_distance(query_emb)
            ep_stmt = (
                select(
                    EpisodeSummary.session_id,
                    EpisodeSummary.summary_content,
                    DbSession.title.label("session_title"),
                    DbSession.updated_at.label("session_updated_at"),
                    DbSession.created_at.label("session_created_at"),
                    ep_dist.label("distance"),
                )
                .join(DbSession, EpisodeSummary.session_id == DbSession.id)
                .where(
                    (EpisodeSummary.user_id == current_user.id) &
                    row_scope &
                    (EpisodeSummary.embedding.isnot(None)) &
                    (ep_dist < 0.62)
                )
                .order_by(ep_dist.asc())
                .limit(limit * 2)
            )
            for sr in (await db.execute(ep_stmt)).all():
                s_id = str(sr.session_id)
                dist = float(sr.distance)
                if s_id not in vec_by_sid or dist < vec_by_sid[s_id]["distance"]:
                    vec_by_sid[s_id] = {
                        "session_id": s_id,
                        "title": sr.session_title or "Untitled session",
                        "summary_content": sr.summary_content or "",
                        "distance": dist,
                        "updated_at": (sr.session_updated_at or sr.session_created_at).isoformat(),
                    }
        except Exception:
            pass

        try:
            sum_dist = SessionSummary.embedding.cosine_distance(query_emb)
            sum_stmt = (
                select(
                    SessionSummary.session_id,
                    SessionSummary.summary_content,
                    DbSession.title.label("session_title"),
                    DbSession.updated_at.label("session_updated_at"),
                    DbSession.created_at.label("session_created_at"),
                    sum_dist.label("distance"),
                )
                .join(DbSession, SessionSummary.session_id == DbSession.id)
                .where(
                    (SessionSummary.user_id == current_user.id) &
                    row_scope &
                    (SessionSummary.embedding.isnot(None)) &
                    (sum_dist < 0.62)
                )
                .order_by(sum_dist.asc())
                .limit(limit * 2)
            )
            for sr in (await db.execute(sum_stmt)).all():
                s_id = str(sr.session_id)
                dist = float(sr.distance)
                if s_id not in vec_by_sid or dist < vec_by_sid[s_id]["distance"]:
                    vec_by_sid[s_id] = {
                        "session_id": s_id,
                        "title": sr.session_title or "Untitled session",
                        "summary_content": sr.summary_content or "",
                        "distance": dist,
                        "updated_at": (sr.session_updated_at or sr.session_created_at).isoformat(),
                    }
        except Exception:
            pass

    vec_items = sorted(vec_by_sid.values(), key=lambda x: x["distance"])

    # 4. Fuse via Reciprocal Rank Fusion (k=60) with symbol-aware dynamic skew
    is_sym = is_symbol_heavy_query(clean_query)
    w_fts = 1.5 if is_sym else 0.9
    w_vec = 0.8 if is_sym else 1.3

    fused = rrf_merge(
        vec_items=vec_items,
        fts_items=fts_items,
        key_fn=lambda x: x["session_id"],
        w_vec=w_vec,
        w_fts=w_fts,
        k=60,
        top_k=limit * 2,
    )

    results_by_session = {}
    for rank_idx, entry in enumerate(fused):
        s_id = entry["key"]
        vec_item = entry["vec_item"]
        fts_item = entry["fts_item"]
        title_hit = title_map.get(s_id)

        score = entry["score"] + (0.025 if title_hit else 0.0)
        if (vec_item and (fts_item or title_hit)) or (title_hit and fts_item):
            match_type = "hybrid"
        elif vec_item:
            match_type = "semantic"
        elif title_hit:
            match_type = "title"
        else:
            match_type = "keyword"

        if fts_item:
            snippet = fts_item["snippet"]
            role = fts_item["role"]
        elif vec_item:
            raw_sum = vec_item["summary_content"].replace("\n", " ").strip()
            summary_excerpt = raw_sum[:130] + ("..." if len(raw_sum) > 130 else "")
            snippet = f"Topic: {summary_excerpt}"
            role = None
        else:
            snippet = f'Title matches "{clean_query}"'
            role = None

        src = fts_item or vec_item or title_hit
        results_by_session[s_id] = {
            "session_id": s_id,
            "title": src["title"],
            "snippet": snippet,
            "match_type": match_type,
            "role": role,
            "version_id": fts_item.get("version_id") if fts_item else None,
            "updated_at": src["updated_at"],
            "score": round(score, 6),
        }

    # Include title-only matches that had no message/semantic hits
    for s_id, t_info in title_map.items():
        if s_id not in results_by_session:
            results_by_session[s_id] = {
                "session_id": s_id,
                "title": t_info["title"],
                "snippet": f'Title matches "{clean_query}"',
                "match_type": "title",
                "role": None,
                "updated_at": t_info["updated_at"],
                "score": 0.025,
            }

    sorted_results = sorted(results_by_session.values(), key=lambda x: x["score"], reverse=True)
    results = sorted_results[:limit]
    if results:
        context_stmt = (
            select(DbSession.id, DbSession.space_id, Space.name)
            .outerjoin(Space, (Space.id == DbSession.space_id) & (Space.user_id == current_user.id))
            .where(
                DbSession.user_id == current_user.id,
                DbSession.id.in_([uuid.UUID(result["session_id"]) for result in results]),
            )
        )
        context = {
            str(session_id): (str(space_id) if space_id else None, space_name)
            for session_id, space_id, space_name in await db.execute(context_stmt)
        }
        for result in results:
            result["space_id"], result["space_name"] = context.get(result["session_id"], (None, None))
    return results
