import json as _json
import uuid
import time
import asyncio
import logging

import anyio
from datetime import datetime, timedelta, timezone as dt_timezone
from pathlib import Path
from collections import defaultdict
from typing import Annotated, Optional, List
from fastapi import APIRouter, Depends, HTTPException, Query, UploadFile, File, Form, Response, Request
from fastapi.responses import FileResponse, JSONResponse, StreamingResponse
from pydantic import BaseModel
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import and_, desc, func, or_, select, text
from sqlalchemy.orm.attributes import flag_modified

from app.core import active_streams
from app.db.database import get_db
from app.db.chat_history import session_scope, visible_chat_session
from app.db.models import Session as DbSession, Message, User, SessionSummary, EpisodeSummary, Space, Document, UserPreference, ChatTurnLease, GuestSessionDeletion
from app.services.document_ingest import (
    chunk_code_or_markdown,
    ingest_scoped_document,
    ingest_source_document,
    parse_document_bytes,
)
from app.services.ocr import create_gemini_ocr, read_ocr_config
from app.services.chat_turns import discard_account_prompt, save_account_prompt
from app.services.session_titles import (
    fallback_session_title,
    generate_and_save_session_title,
    track_background_title_task,
)
from app.services.user_preferences import write_preferences
from app.providers.models import normalize_thinking
from app.services.attachment_cleanup import clean_queued_attachments, queue_attachment_cleanup
from app.services.attachment_storage import (
    attachments_from, delete_stored_attachments, download_url, load_attached_images,
    local_attachment_path, public_attachments, public_message_meta, save_attachment, split_storage_key,
)
from app.services.hybrid_search import rrf_merge, is_symbol_heavy_query
from app.core.embeddings import get_embedding
from app.db.mongo import (
    get_guest_session,
    create_or_update_guest_session,
    delete_guest_session,
    append_guest_message,
    discard_trailing_guest_user_message,
    guest_lease_active,
    lease_existing_guest_turn,
    release_guest_turn,
    truncate_guest_session_messages,
)
from app.db.branches import conversation, link_chain, select_version
from app.db.session_claims import claim_guest_session, guest_session_unavailable, lock_guest_session, session_uuid
from app.db.turn_leases import keep_turn_open, release_turn
from app.api.auth import get_current_user, get_current_user_optional
from app.orchestrator.agent import AgentOrchestrator
from app.services.provider_connections import available_models, resolve_model

router = APIRouter(prefix="/chat", tags=["chat"])

@router.get("/models")
async def list_models(
    request: Request,
    current_user: Optional[User] = Depends(get_current_user_optional),
    db: AsyncSession = Depends(get_db),
):
    """Returns available models configured on the server with capability flags."""
    if current_user is None and request.headers.get("authorization"):
        raise HTTPException(401, "Sign in again to load your models.")
    models = await available_models(db, current_user.id if current_user else None)
    return [m.model_dump() for m in models]

class SessionRenameRequest(BaseModel):
    title: str

def _serialize_session_item(session: DbSession, space_name: Optional[str]) -> dict:
    return {
        "id": str(session.id),
        "title": session.title,
        "space_name": space_name,
        "space_id": str(session.space_id) if session.space_id else None,
        "created_at": session.created_at.isoformat(),
        "updated_at": session.updated_at.isoformat(),
    }


def _encode_session_cursor(session: DbSession) -> str:
    ts = session.updated_at or session.created_at
    return f"{ts.isoformat()}|{session.id}"


def _decode_session_cursor(raw_cursor: str) -> tuple[datetime, uuid.UUID]:
    try:
        ts_part, id_part = raw_cursor.split("|", 1)
        ts = datetime.fromisoformat(ts_part)
        if ts.tzinfo is None:
            ts = ts.replace(tzinfo=dt_timezone.utc)
        return ts, uuid.UUID(id_part)
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid pagination cursor.")


@router.get("/sessions")
async def list_sessions(
    limit: Optional[int] = Query(default=None, ge=1, le=200),
    space_id: Optional[uuid.UUID] = Query(default=None),
    quick_only: bool = Query(default=False),
    current_user: Optional[User] = Depends(get_current_user_optional),
    db: AsyncSession = Depends(get_db),
    ids: Annotated[Optional[List[uuid.UUID]], Query(max_length=50)] = None,
):
    if not current_user:
        return []
    scope = visible_chat_session(current_user.id, space_id=space_id, quick_only=quick_only)
    stmt = (
        select(DbSession, Space.name)
        .outerjoin(Space, (Space.id == DbSession.space_id) & (Space.user_id == current_user.id))
        .where(scope)
        .order_by(desc(DbSession.updated_at), desc(DbSession.id))
    )
    if ids is not None:
        stmt = stmt.where(DbSession.id.in_(ids))
    if limit is not None:
        stmt = stmt.limit(limit)
    return [
        _serialize_session_item(s, space_name)
        for s, space_name in await db.execute(stmt)
    ]


@router.get("/sessions/page")
async def list_sessions_page(
    limit: int = Query(default=25, ge=1, le=100),
    cursor: Optional[str] = Query(default=None),
    space_id: Optional[uuid.UUID] = Query(default=None),
    quick_only: bool = Query(default=False),
    current_user: Optional[User] = Depends(get_current_user_optional),
    db: AsyncSession = Depends(get_db),
):
    if not current_user:
        return {"items": [], "next_cursor": None, "has_more": False}

    page_clauses = [visible_chat_session(current_user.id, space_id=space_id, quick_only=quick_only)]
    if cursor:
        cursor_ts, cursor_id = _decode_session_cursor(cursor)
        page_clauses.append(
            or_(
                DbSession.updated_at < cursor_ts,
                and_(DbSession.updated_at == cursor_ts, DbSession.id < cursor_id),
            )
        )

    stmt = (
        select(DbSession, Space.name)
        .outerjoin(Space, (Space.id == DbSession.space_id) & (Space.user_id == current_user.id))
        .where(*page_clauses)
        .order_by(desc(DbSession.updated_at), desc(DbSession.id))
        .limit(limit + 1)
    )
    rows = (await db.execute(stmt)).all()
    has_more = len(rows) > limit
    page_rows = rows[:limit]
    next_cursor = _encode_session_cursor(page_rows[-1][0]) if has_more and page_rows else None

    return {
        "items": [_serialize_session_item(s, space_name) for s, space_name in page_rows],
        "next_cursor": next_cursor,
        "has_more": has_more,
    }


@router.get("/usage")
async def get_account_usage(
    current_user: Optional[User] = Depends(get_current_user_optional),
    db: AsyncSession = Depends(get_db)
):
    """Returns cumulative token usage across all saved sessions for the authenticated user."""
    if not current_user:
        return {
            "authenticated": False,
            "input_tokens": 0,
            "output_tokens": 0,
            "cached_tokens": 0,
            "total_tokens": 0,
            "turns_count": 0,
            "sessions_count": 0,
            "estimated_turns": 0,
            "by_model": [],
        }

    stmt = (
        select(Message.session_id, Message.role, Message.content, Message.meta)
        .join(DbSession, Message.session_id == DbSession.id)
        .where(DbSession.user_id == current_user.id)
        .order_by(Message.session_id, Message.created_at.asc())
    )
    rows = (await db.execute(stmt)).fetchall()

    input_tokens = 0
    output_tokens = 0
    cached_tokens = 0
    total_tokens = 0
    turns_count = 0
    estimated_turns = 0
    sessions_seen = set()
    by_model_map = {}

    # Estimate legacy turns lacking stored meta.usage from cumulative message chars/4
    session_running_chars = defaultdict(int)
    for row in rows:
        sessions_seen.add(row.session_id)
        content_len = len(row.content or "")
        if row.role == "user":
            session_running_chars[row.session_id] += content_len
            continue
        if row.role != "model":
            continue

        meta = row.meta if isinstance(row.meta, dict) else {}
        attempts = [*meta.get("previous_attempts", []), {**meta, "content_length": content_len}]
        for attempt in attempts:
            turns_count += 1
            model_id = attempt.get("model") or "unknown"
            usage = attempt.get("usage")
            if isinstance(usage, dict) and usage.get("total_tokens") is not None:
                u_in = int(usage.get("input_tokens") or 0)
                u_out = int(usage.get("output_tokens") or 0)
                u_cached = int(usage.get("cached_tokens") or 0)
                u_tot = int(usage.get("total_tokens") or (u_in + u_out))
                is_est = bool(usage.get("estimated"))
            else:
                prior_chars = session_running_chars[row.session_id]
                attempt_chars = attempt["content_length"]
                u_in = max(1, prior_chars // 4) if prior_chars else 0
                u_out = max(1, attempt_chars // 4) if attempt_chars else 0
                u_cached = 0
                u_tot = u_in + u_out
                is_est = True

            input_tokens += u_in
            output_tokens += u_out
            cached_tokens += u_cached
            total_tokens += u_tot
            if is_est:
                estimated_turns += 1

            bucket = by_model_map.setdefault(
                model_id,
                {
                    "model": model_id,
                    "input_tokens": 0,
                    "output_tokens": 0,
                    "cached_tokens": 0,
                    "total_tokens": 0,
                    "turns_count": 0,
                    "estimated_turns": 0,
                },
            )
            bucket["input_tokens"] += u_in
            bucket["output_tokens"] += u_out
            bucket["cached_tokens"] += u_cached
            bucket["total_tokens"] += u_tot
            bucket["turns_count"] += 1
            if is_est:
                bucket["estimated_turns"] += 1

            session_running_chars[row.session_id] += attempt["content_length"]

    by_model = sorted(by_model_map.values(), key=lambda m: m["total_tokens"], reverse=True)

    return {
        "authenticated": True,
        "input_tokens": input_tokens,
        "output_tokens": output_tokens,
        "cached_tokens": cached_tokens,
        "total_tokens": total_tokens,
        "turns_count": turns_count,
        "sessions_count": len(sessions_seen),
        "estimated_turns": estimated_turns,
        "by_model": by_model,
    }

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

@router.get("/sessions/{session_id}")
async def get_session_history(
    session_id: str,
    current_user: Optional[User] = Depends(get_current_user_optional),
    db: AsyncSession = Depends(get_db)
):
    sid = session_uuid(session_id)
    if current_user:
        stmt = select(DbSession).where(
            (DbSession.id == sid) & (DbSession.user_id == current_user.id) &
            (visible_chat_session(current_user.id) | (DbSession.temporary_until > func.now()))
        )
        res = await db.execute(stmt)
        session = res.scalar_one_or_none()
        if not session:
            # Check if this is an unowned guest session and auto-claim it for current_user
            claimed_id = await claim_guest_session(session_id, current_user.id, db)
            if claimed_id:
                stmt = select(DbSession).where(
                    (DbSession.id == claimed_id) & visible_chat_session(current_user.id)
                )
                res = await db.execute(stmt)
                session = res.scalar_one_or_none()

        if not session:
            raise HTTPException(status_code=404, detail="Session not found")

        space_name = None
        if session.space_id:
            space_name = await db.scalar(select(Space.name).where(Space.id == session.space_id))

        return {
            "session": {
                "id": str(session.id),
                "title": session.title,
                "temporary_until": session.temporary_until,
                "space_id": str(session.space_id) if session.space_id else None,
                "space_name": space_name,
            },
            "messages": await conversation(db, session.id)
        }
    else:
        if await guest_session_unavailable(db, session_id):
            raise HTTPException(404, "Session not found")
        # 1. Look up in MongoDB guest_sessions
        guest_doc = await get_guest_session(session_id)
        if guest_doc:
            msgs = guest_doc.get("messages", [])
            valid_messages = [
                {**m, "metadata": public_message_meta(m.get("metadata"), session_id, m.get("id"))}
                for m in msgs
                if m.get("role") in ["user", "model", "assistant"]
            ]
            if not valid_messages:
                raise HTTPException(status_code=404, detail="Session not found")

            return {
                "session": {
                    "id": str(guest_doc["_id"]),
                    "title": guest_doc.get("title", "New Chat"),
                    "model": guest_doc.get("model")
                },
                "messages": valid_messages
            }

        # 2. Fallback to PostgreSQL for legacy guest sessions
        stmt = select(DbSession).where((DbSession.id == sid) & (DbSession.user_id.is_(None)))
        res = await db.execute(stmt)
        session = res.scalar_one_or_none()
        if not session:
            raise HTTPException(status_code=404, detail="Session not found")

        space_name = None
        if session.space_id:
            space_name = await db.scalar(select(Space.name).where(Space.id == session.space_id))

        return {
            "session": {
                "id": str(session.id),
                "title": session.title,
                "space_id": str(session.space_id) if session.space_id else None,
                "space_name": space_name,
            },
            "messages": await conversation(db, session.id)
        }

@router.get("/sessions/{session_id}/messages/{message_id}/attachments/{attachment_id}")
async def open_chat_attachment(
    session_id: uuid.UUID,
    message_id: uuid.UUID,
    attachment_id: uuid.UUID,
    current_user: Optional[User] = Depends(get_current_user_optional),
    db: AsyncSession = Depends(get_db),
):
    if current_user:
        meta = await db.scalar(
            select(Message.meta).join(DbSession)
            .where(Message.session_id == session_id, Message.id == message_id,
                   Message.role == "user", DbSession.user_id == current_user.id)
        )
    else:
        if await guest_session_unavailable(db, str(session_id)):
            raise HTTPException(404, "Attachment not found")
        guest = await get_guest_session(str(session_id))
        meta = next((m.get("metadata") for m in (guest or {}).get("messages", [])
                     if m.get("id") == str(message_id) and m.get("role") == "user"), None)

    attachment = next((item for item in attachments_from(meta)
                       if item.get("id") == str(attachment_id)), None)
    if not attachment or not attachment.get("storage_key"):
        raise HTTPException(status_code=404, detail="Attachment not found")
    try:
        backend, key = split_storage_key(attachment["storage_key"])
        if backend == "r2":
            return JSONResponse({"url": await download_url(key)}, headers={"Cache-Control": "private, no-store"})
        path = local_attachment_path(key)
        if not await asyncio.to_thread(path.is_file):
            raise FileNotFoundError
    except FileNotFoundError:
        raise HTTPException(status_code=404, detail="Attachment not found") from None
    preview = attachment.get("preview_content_type")
    return FileResponse(path, media_type=preview or "application/octet-stream",
                        filename=None if preview else attachment["filename"],
                        headers={"Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff"})


@router.patch("/sessions/{session_id}")
async def rename_session(
    session_id: str,
    req: SessionRenameRequest,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db)
):
    clean_title = (req.title or "").strip()[:255]
    if not clean_title:
        raise HTTPException(status_code=400, detail="Session title cannot be empty")
    try:
        sid = uuid.UUID(str(session_id))
    except ValueError:
        raise HTTPException(status_code=400, detail="Invalid session ID")

    res = await db.execute(
        select(DbSession).where((DbSession.id == sid) & (DbSession.user_id == current_user.id))
    )
    session = res.scalar_one_or_none()
    if not session:
        raise HTTPException(status_code=404, detail="Session not found")

    session.title = clean_title
    await db.commit()
    await db.refresh(session)
    return {"id": str(session.id), "title": session.title}


@router.post("/sessions/{session_id}/versions/{message_id}")
async def show_version(
    session_id: str,
    message_id: str,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db)
):
    """Switch the chat to the branch this version of a prompt or reply is on."""
    try:
        sid, mid = uuid.UUID(session_id), uuid.UUID(message_id)
    except ValueError:
        raise HTTPException(status_code=400, detail="Invalid ID")
    session = await db.scalar(select(DbSession).where(
        DbSession.id == sid, DbSession.user_id == current_user.id,
    ).with_for_update())
    message = session and await db.scalar(select(Message).where((Message.id == mid) & (Message.session_id == sid)))
    if not message:
        raise HTTPException(status_code=404, detail="This version no longer exists.")
    lease = await db.get(ChatTurnLease, sid)
    if active_streams.is_streaming(session_id) or (lease and lease.expires_at > datetime.now(dt_timezone.utc)):
        raise HTTPException(status_code=409, detail="Wait for the reply to finish, then switch versions.")
    await select_version(db, session, message)
    # Looking at another version isn't activity: the chat keeps its place in the list
    # (without this, changing any column bumps updated_at).
    flag_modified(session, "updated_at")
    await db.commit()
    return {"messages": await conversation(db, sid)}


@router.delete("/sessions/{session_id}")
async def delete_session(
    session_id: str,
    current_user: Optional[User] = Depends(get_current_user_optional),
    db: AsyncSession = Depends(get_db)
):
    """
    Deletes a conversation session.
    For authenticated users: Performs full Git-style memory lineage rollback
    (restoring any superseded parent memories) before deleting the session.
    For guests: Removes session from MongoDB / Postgres.
    """
    sid = session_uuid(session_id)
    if current_user:
        stmt = select(DbSession).where(DbSession.id == sid, DbSession.user_id == current_user.id).with_for_update()
        res = await db.execute(stmt)
        session = res.scalar_one_or_none()
        if not session:
            raise HTTPException(status_code=404, detail="Session not found")

        # Stop a reply still being generated for this chat; it saves nothing.
        active_streams.cancel_for_deleted_session(session_id)

        # 1. Safe Multi-Session Provenance Cleanup: remove this session's evidence links & unshared auto-memories
        from app.services.memory_service import cleanup_session_memories
        from app.services.space_progress import rollback_progress_for_session
        cleanup_result = await cleanup_session_memories(
            session_id=session_id,
            user_id=str(current_user.id),
            db=db,
            space_id=session.space_id,
        )
        progress_cleanup = await rollback_progress_for_session(db, current_user.id, session.id)
        cleanup_result["deleted_progress"] = progress_cleanup["deleted_progress"]
        cleanup_result["reverted_progress"] = progress_cleanup["reverted_progress"]

        # 2. Delete the session
        message_metas = await db.scalars(select(Message.meta).where(Message.session_id == session.id))
        storage_keys = [item.get("storage_key") for meta in message_metas for item in attachments_from(meta)]
        storage_keys.extend(await db.scalars(select(Document.storage_key).where(Document.session_id == session.id)))
        await db.delete(session)
        queued = await queue_attachment_cleanup(db, storage_keys)
        await db.commit()
        await clean_queued_attachments(queued)

        return {
            "success": True,
            "session_id": session_id,
            "cleanup": cleanup_result,
            "rollback": cleanup_result  # Keep backward compatibility key for client responses
        }
    else:
        await lock_guest_session(db, session_id)
        if await guest_session_unavailable(db, session_id):
            return {"success": True, "session_id": session_id}
        active_streams.cancel_for_deleted_session(session_id)
        guest = await get_guest_session(session_id)
        storage_keys = [
            item.get("storage_key") for message in (guest or {}).get("messages", [])
            for item in attachments_from(message.get("metadata"))
        ]
        legacy = await db.scalar(select(DbSession).where(
            DbSession.id == sid, DbSession.user_id.is_(None),
        ).with_for_update()) if sid else None
        if legacy:
            message_metas = await db.scalars(select(Message.meta).where(Message.session_id == sid))
            storage_keys.extend(item.get("storage_key") for meta in message_metas for item in attachments_from(meta))
            storage_keys.extend(await db.scalars(select(Document.storage_key).where(Document.session_id == sid)))
            await db.delete(legacy)
        if guest or legacy:
            expiry = datetime.now(dt_timezone.utc) + timedelta(days=2)
            await db.execute(insert(GuestSessionDeletion).values(
                guest_id=session_id, expires_at=expiry,
            ).on_conflict_do_update(index_elements=["guest_id"], set_={"expires_at": expiry}))
        queued = await queue_attachment_cleanup(db, storage_keys)
        await db.commit()
        if guest:
            await delete_guest_session(session_id)
        await clean_queued_attachments(queued)
        return {"success": True, "session_id": session_id}

def extract_document_text(filename: str, file_bytes: bytes) -> str:
    ext = filename.split(".")[-1].lower() if "." in filename else ""
    try:
        if ext == "pdf":
            import io
            from pypdf import PdfReader
            reader = PdfReader(io.BytesIO(file_bytes))
            pages_text = []
            for idx, page in enumerate(reader.pages[:25]):
                t = page.extract_text()
                if t:
                    pages_text.append(f"--- Page {idx+1} ---\n{t.strip()}")
            return "\n\n".join(pages_text) or "[Empty PDF]"
        elif ext == "docx":
            import io
            from docx import Document as DocxReader
            doc = DocxReader(io.BytesIO(file_bytes))
            return "\n".join([p.text for p in doc.paragraphs if p.text.strip()]) or "[Empty DOCX]"
        elif ext in ["csv", "tsv"]:
            import io
            import pandas as pd
            df = pd.read_csv(io.BytesIO(file_bytes), sep="\t" if ext == "tsv" else ",")
            return f"Dataset with {len(df)} rows:\n{df.head(25).to_string()}\n\nSummary stats:\n{df.describe(include='all').to_string()}"
        elif ext == "zip":
            import io, zipfile
            with zipfile.ZipFile(io.BytesIO(file_bytes)) as z:
                infos = z.infolist()
                file_list = [i.filename for i in infos]
                contents = [f"ZIP Archive contains {len(file_list)} files:\n" + "\n".join(file_list[:40])]
                for info in infos[:8]:
                    fname = info.filename
                    if not fname.endswith("/") and info.file_size <= 2 * 1024 * 1024:
                        fext = fname.split(".")[-1].lower() if "." in fname else ""
                        if fext in ["txt", "md", "py", "ts", "js", "json", "html", "css", "yml", "yaml", "sh"]:
                            try:
                                raw = z.read(info).decode("utf-8", errors="ignore")
                                contents.append(f"\n--- File: {fname} ---\n{raw[:3000]}")
                            except Exception:
                                pass
                return "\n".join(contents)
        else:
            return file_bytes.decode("utf-8", errors="ignore")
    except Exception as e:
        return f"[Error parsing document: {str(e)}]"


async def _store_chat_uploads(db, user_id, session_id, images, documents):
    stored = []
    try:
        for img in images:
            meta = await save_attachment(
                img["filename"], img["bytes"], mime_type=img["mime_type"],
                is_image=True, allow_r2=user_id is not None,
            )
            if img.get("ocr_used"):
                meta["ocr_used"] = True
            if img.get("ocr_warnings"):
                meta["ocr_warnings"] = img["ocr_warnings"]
            stored.append(meta)
        for doc_entry in documents:
            if len(doc_entry) == 3:
                filename, data, parsed_doc = doc_entry
            else:
                filename, data = doc_entry
                parsed_doc = None
            if user_id is None:
                meta = {"filename": filename, "size": len(data), "is_image": False}
                if parsed_doc:
                    if parsed_doc.get("ocr_used"):
                        meta["ocr_used"] = True
                        meta["ocr_pages"] = parsed_doc.get("ocr_pages", [])
                    if parsed_doc.get("ocr_warnings"):
                        meta["ocr_warnings"] = parsed_doc["ocr_warnings"]
                stored.append(meta)
            else:
                doc = await ingest_scoped_document(
                    db, user_id, filename, data, session_id=session_id, parsed=parsed_doc
                )
                meta = {"id": str(doc.id), "filename": doc.filename, "size": len(data),
                        "is_image": False, "storage_key": doc.storage_key}
                if getattr(doc, "ocr_used", False):
                    meta["ocr_used"] = True
                    meta["ocr_pages"] = getattr(doc, "ocr_pages", [])
                if getattr(doc, "ocr_warnings", None):
                    meta["ocr_warnings"] = doc.ocr_warnings
                stored.append(meta)
    except Exception:
        await delete_stored_attachments(item.get("storage_key") for item in stored)
        raise
    return stored


def _reuse_edited_prompt(old_content, old_meta, new_prompt):
    display = (old_meta or {}).get("display_content")
    if isinstance(display, str) and old_content.endswith(f"\n\n{display}"):
        return old_content.removesuffix(f"\n\n{display}") + f"\n\n{new_prompt}"
    return new_prompt


async def _apply_non_vision_image_ocr(
    prompt: str,
    image_items: List[dict],
    ocr_fn,
) -> tuple[str, List[tuple[str, str]]]:
    if ocr_fn is None:
        raise HTTPException(400, "The selected model does not support image attachments.")
    ocr_blocks: List[str] = []
    ocr_image_texts: List[tuple[str, str]] = []
    for img in image_items:
        try:
            res = await ocr_fn(img["bytes"], img["mime_type"], filename=img["filename"], page_number=1)
            extracted = str(res.get("text") or "").strip()
            if extracted:
                img["ocr_used"] = True
                ocr_image_texts.append((img["filename"], extracted))
                ocr_blocks.append(f"[Attached image OCR: {img['filename']}]\n{extracted[:12000]}")
            if res.get("warnings"):
                img["ocr_warnings"] = list(res["warnings"])
        except Exception as exc:
            img["ocr_warnings"] = [f"OCR failed: {exc}"]
    if ocr_blocks:
        prompt = "\n\n".join(ocr_blocks) + f"\n\n{prompt}"
    return prompt, ocr_image_texts

GUEST_RPM_LIMIT = 10  # 10 requests per minute
GUEST_WINDOW_SECONDS = 60
_guest_request_timestamps = defaultdict(list)

def enforce_guest_rate_limit(client_ip: str) -> None:
    now = time.monotonic()
    # Periodically evict stale IPs so the map never grows unbounded.
    if len(_guest_request_timestamps) > 1024:
        stale = [ip for ip, ts in _guest_request_timestamps.items() if not ts or now - ts[-1] >= GUEST_WINDOW_SECONDS]
        for ip in stale:
            _guest_request_timestamps.pop(ip, None)
    history = _guest_request_timestamps[client_ip]
    valid = [t for t in history if now - t < GUEST_WINDOW_SECONDS]
    if valid:
        _guest_request_timestamps[client_ip] = valid
    else:
        _guest_request_timestamps.pop(client_ip, None)
    if len(valid) >= GUEST_RPM_LIMIT:
        raise HTTPException(
            status_code=429,
            detail=f"Guest rate limit reached (maximum {GUEST_RPM_LIMIT} requests/minute). Please sign in to continue chatting."
        )
    _guest_request_timestamps[client_ip].append(now)

@router.post("/stream")
async def chat_stream(
    request: Request,
    prompt: str = Form(...),
    temporary_memory: bool = Form(False),
    session_id: Optional[str] = Form(None),
    space_id: Optional[str] = Form(None),
    model: Optional[str] = Form(None),
    thinking: Optional[str] = Form(None),
    image: Optional[UploadFile] = File(None),
    images: Optional[List[UploadFile]] = File(None),
    file: Optional[UploadFile] = File(None),
    files: Optional[List[UploadFile]] = File(None),
    timezone: Optional[str] = Form(None),
    truncate_from_message_id: Optional[str] = Form(None),
    skip_save_user_message: Optional[bool] = Form(False),
    is_retry: Optional[bool] = Form(False),
    current_user: Optional[User] = Depends(get_current_user_optional),
    db: AsyncSession = Depends(get_db),
    response: Response = None
):
    if current_user is None and request.headers.get("authorization"):
        raise HTTPException(401, "Sign in again to use your selected model.")

    # Guardrails for Unauthenticated / Guest Users
    if not current_user:
        # 1. IP Rate Limiting
        client_ip = request.headers.get("x-forwarded-for") or (request.client.host if request.client else "unknown")
        enforce_guest_rate_limit(client_ip)

        # 2. Prompt Length Limit
        if len(prompt) > 3000:
            raise HTTPException(
                status_code=400,
                detail="Guest prompts are limited to 3,000 characters. Please sign in to send larger prompts."
            )

    raw_display_prompt = prompt

    raw_images: List[UploadFile] = []
    if images:
        raw_images.extend(images)
    if image:
        raw_images.append(image)

    raw_files: List[UploadFile] = []
    if files:
        raw_files.extend(files)
    if file:
        raw_files.append(file)

    if len(raw_images) + len(raw_files) > 10:
        raise HTTPException(
            status_code=400,
            detail="You can attach at most 10 files per message."
        )

    # 1. Read attached images and documents
    image_items: List[dict] = []
    pending_docs: List[tuple] = []

    for img_file in raw_images:
        img_bytes = await img_file.read()
        img_mime = img_file.content_type or "image/png"
        img_name = Path(img_file.filename or "image.png").name
        if not current_user and len(img_bytes) > 3 * 1024 * 1024:
            raise HTTPException(
                status_code=400,
                detail="Guest image uploads are limited to 3MB. Please sign in to upload larger files."
            )
        if len(img_bytes) > 10 * 1024 * 1024:
            raise HTTPException(status_code=400, detail=f"Image '{img_name}' exceeds 10 MB limit.")
        image_items.append({"bytes": img_bytes, "mime_type": img_mime, "filename": img_name, "size": len(img_bytes)})

    ocr_cfg = read_ocr_config()
    ocr_fn = create_gemini_ocr(config=ocr_cfg)

    doc_blocks: List[str] = []
    for doc_file in raw_files:
        file_bytes = await doc_file.read()
        filename = Path(doc_file.filename or "uploaded_file").name
        f_ext = filename.split(".")[-1].lower() if "." in filename else ""

        if f_ext in ["png", "jpg", "jpeg", "webp", "gif"]:
            if not current_user and len(file_bytes) > 3 * 1024 * 1024:
                raise HTTPException(
                    status_code=400,
                    detail="Guest image uploads are limited to 3MB. Please sign in to upload larger files."
                )
            if len(file_bytes) > 10 * 1024 * 1024:
                raise HTTPException(status_code=400, detail=f"Image '{filename}' exceeds 10 MB limit.")
            image_items.append({
                "bytes": file_bytes,
                "mime_type": doc_file.content_type or f"image/{f_ext}",
                "filename": filename,
                "size": len(file_bytes),
            })
        else:
            if not current_user and len(file_bytes) > 5 * 1024 * 1024:
                raise HTTPException(
                    status_code=400,
                    detail="Guest document uploads are limited to 5MB. Please sign in to upload larger files."
                )
            if len(file_bytes) > 20 * 1024 * 1024:
                raise HTTPException(status_code=400, detail=f"File '{filename}' exceeds 20 MB limit.")
            parsed_pdf = None
            if f_ext == "pdf" and ocr_fn is not None:
                parsed_pdf = await parse_document_bytes(
                    file_bytes,
                    "pdf",
                    filename,
                    ocr_fn=ocr_fn,
                    ocr_max_pages=ocr_cfg.max_pages,
                    ocr_min_page_chars=ocr_cfg.min_page_chars,
                )
                if parsed_pdf["chunks"]:
                    extracted_doc = "\n\n".join(
                        f"--- Page {c['page_number']} ---\n{c['chunk_text']}"
                        for c in parsed_pdf["chunks"]
                    )
                else:
                    extracted_doc = "[Empty PDF]"
            else:
                extracted_doc = await asyncio.to_thread(extract_document_text, filename, file_bytes)
            pending_docs.append((filename, file_bytes, parsed_pdf))
            doc_blocks.append(f"<AttachedDocument name=\"{filename}\">\n{extracted_doc}\n</AttachedDocument>")

    if doc_blocks:
        prompt = "\n\n".join(doc_blocks) + f"\n\n{prompt}"

    if not (prompt or "").strip() and not skip_save_user_message:
        if image_items:
            prompt = "Describe this image."
            raw_display_prompt = prompt
        else:
            raise HTTPException(status_code=400, detail="Prompt cannot be empty.")

    # Apply a Space default before the remembered account choice when the composer
    # did not explicitly pick a model. Verify saved choices still exist.
    explicit_model = model is not None
    preferences = None
    space_model_id = None
    if current_user and (model is None or thinking is None):
        preferences = await db.get(UserPreference, current_user.id)
    if current_user and model is None:
        if session_id:
            space_model_id = await db.scalar(
                select(Space.default_model_id).join(DbSession, DbSession.space_id == Space.id)
                .where(DbSession.id == session_id, DbSession.user_id == current_user.id)
            )
        elif space_id:
            try:
                requested_space = uuid.UUID(str(space_id))
            except ValueError:
                raise HTTPException(400, "Invalid space_id") from None
            space_model_id = await db.scalar(select(Space.default_model_id).where(
                Space.id == requested_space, Space.user_id == current_user.id,
            ))
        remembered = preferences.last_model_id if preferences else None
        if space_model_id or remembered:
            available = {item.id for item in await available_models(db, current_user.id)}
            model = next((choice for choice in (space_model_id, remembered) if choice in available), None)
    if thinking is None and preferences:
        thinking = preferences.thinking_mode

    # Resolve credentials and validate capabilities before writing the turn.
    provider, model_spec = await resolve_model(db, current_user.id if current_user else None, model, thinking)
    supports_vision = bool(model_spec and model_spec.supports_vision)
    ocr_image_texts: List[tuple[str, str]] = []
    if not supports_vision and image_items:
        prompt, ocr_image_texts = await _apply_non_vision_image_ocr(prompt, image_items, ocr_fn)

    # 3. Resolve or create session
    resolved_session_id = session_id
    is_new_session = False
    initial_title: Optional[str] = None
    regenerate_message_id = None
    restore_prompt_id = None
    resolved_space_id = None
    saved_user_msg_id: Optional[str] = None
    remembered_preferences = {}
    history = []
    lease_id = uuid.uuid4()

    all_user_att_metas: List[dict] = []

    if current_user:
        if session_id:
            stmt = select(DbSession).where(
                DbSession.id == session_uuid(session_id), DbSession.user_id == current_user.id,
            ).with_for_update()
            res = await db.execute(stmt)
            session = res.scalar_one_or_none()
            if not session:
                raise HTTPException(status_code=404, detail="Session not found")
        else:
            space_uuid = None
            if space_id:
                try:
                    space_uuid = uuid.UUID(str(space_id))
                except ValueError:
                    raise HTTPException(status_code=400, detail="Invalid space_id")
                sp_res = await db.execute(
                    select(Space).where((Space.id == space_uuid) & (Space.user_id == current_user.id))
                )
                if not sp_res.scalar_one_or_none():
                    raise HTTPException(status_code=404, detail="Space not found")

            initial_title = fallback_session_title(raw_display_prompt)
            is_new_session = True
            session = DbSession(
                user_id=current_user.id,
                space_id=space_uuid,
                title=initial_title,
                memory_excluded=temporary_memory is True or not current_user.memory_enabled,
                temporary_until=(datetime.now(dt_timezone.utc) + timedelta(hours=24)
                                 if temporary_memory is True else None),
            )
            db.add(session)
            await db.commit()
            await db.refresh(session)

        if session.temporary_until and session.temporary_until <= datetime.now(dt_timezone.utc):
            raise HTTPException(status_code=410, detail="Temporary chat expired")
        memory_excluded = session.memory_excluded
        mode = await db.scalar(select(Space.memory_mode).where(
            Space.id == session.space_id, Space.user_id == current_user.id
        )) if session.space_id else "default"
        if memory_excluded or not current_user.memory_enabled or mode == "off":
            memory_access = "off"
        elif not current_user.memory_learning:
            memory_access = "read"
        elif mode == "default" and current_user.memory_share:
            memory_access = "share"
        else:
            memory_access = "local"
        resolved_session_id = str(session.id)
        resolved_space_id = str(session.space_id) if session.space_id else None

        previous_lease = await db.get(ChatTurnLease, session.id)
        if previous_lease:
            if previous_lease.expires_at > datetime.now(dt_timezone.utc):
                raise HTTPException(409, "Wait for the reply to finish.")
            await db.delete(previous_lease)
            await db.flush()
            if previous_lease.owns_prompt:
                await discard_account_prompt(
                    db, session.id, previous_lease.prompt_id, previous_lease.restore_prompt_id,
                    remove_empty_chat=False,
                )

        # Editing a prompt adds a version beside it; what followed the old one stays there.
        edited_msg = None
        if session_id and truncate_from_message_id and not skip_save_user_message:
            try:
                await link_chain(db, session.id)
                edited_msg = await db.scalar(
                    select(Message).where(
                        Message.id == uuid.UUID(str(truncate_from_message_id)),
                        Message.session_id == session.id, Message.role == "user",
                    )
                )
            except ValueError:
                pass

        existing_turn_msg = None
        if skip_save_user_message and session_id:
            existing_turn_msg = (
                await db.execute(
                    select(Message)
                    .where((Message.session_id == session.id) & (Message.role == "user") & (Message.is_active.is_(True)))
                    .order_by(desc(Message.created_at))
                    .limit(1)
                )
            ).scalar_one_or_none()
            if not existing_turn_msg and truncate_from_message_id:
                raise HTTPException(status_code=409, detail="The latest reply changed. Refresh the chat and try again.")

        if existing_turn_msg:
            chain = await link_chain(db, session.id)
            latest = chain[-1] if chain else None
            if latest and latest.role in ("model", "assistant") and latest.parent_id == existing_turn_msg.id:
                regenerate_message_id = str(latest.id)
            if truncate_from_message_id and truncate_from_message_id != regenerate_message_id:
                raise HTTPException(status_code=409, detail="The latest reply changed. Refresh the chat and try again.")
            saved_user_msg_id = str(existing_turn_msg.id)
            prompt = existing_turn_msg.content
            all_user_att_metas = attachments_from(existing_turn_msg.meta)
            if not image_items:
                image_items = await load_attached_images(existing_turn_msg.meta)
                if not supports_vision and image_items and "[Attached image OCR:" not in prompt:
                    prompt, _ = await _apply_non_vision_image_ocr(prompt, image_items, ocr_fn)
        else:
            last_seq_stmt = (
                select(func.coalesce(func.max(Message.turn_seq), 0))
                .where((Message.session_id == session.id) & (Message.is_active.is_(True)))
            )
            current_turn_seq = ((await db.execute(last_seq_stmt)).scalar() or 0) + 1
            if edited_msg:
                current_turn_seq = edited_msg.turn_seq or current_turn_seq
                parent_id = edited_msg.parent_id
            else:
                chain = await link_chain(db, session.id)
                parent_id = chain[-1].id if chain else None

            # Persist the prompt and its file references together before streaming.
            reused_attachments = bool(edited_msg and not raw_images and not raw_files)
            if reused_attachments:
                all_user_att_metas = attachments_from(edited_msg.meta)
                image_items = await load_attached_images(edited_msg.meta)
                prompt = _reuse_edited_prompt(edited_msg.content, edited_msg.meta, prompt)
                if not supports_vision and image_items and "[Attached image OCR:" not in prompt:
                    prompt, _ = await _apply_non_vision_image_ocr(prompt, image_items, ocr_fn)
            else:
                all_user_att_metas = await _store_chat_uploads(db, current_user.id, session.id, image_items, pending_docs)
                for img_name, extracted_text in ocr_image_texts:
                    chunks = [
                        {
                            "page_number": 1,
                            "chunk_text": c["chunk_text"],
                            "metadata": {"ocr_used": True},
                        }
                        for c in chunk_code_or_markdown(extracted_text, path=img_name)
                    ]
                    if chunks:
                        await ingest_source_document(
                            db,
                            current_user.id,
                            session_id=session.id,
                            source_kind="file",
                            filename=img_name,
                            file_type=img_name.split(".")[-1].lower() if "." in img_name else "png",
                            storage_key=None,
                            doc_metadata={"ocr_used": True, "ocr_pages": [1], "attachment_image": True},
                            chunks=chunks,
                        )
            user_meta_payload = {"has_image": bool(image_items)}
            if prompt != raw_display_prompt:
                user_meta_payload["display_content"] = raw_display_prompt
            if all_user_att_metas:
                user_meta_payload["attachment"] = all_user_att_metas[0]
                user_meta_payload["attachments"] = all_user_att_metas

            new_user_msg = Message(
                session_id=session.id,
                user_id=current_user.id,
                turn_seq=current_turn_seq,
                role="user",
                content=prompt,
                meta=user_meta_payload,
                memory_access=memory_access,
                parent_id=parent_id,
                # Another version takes over in select_version below.
                is_selected=not edited_msg,
                is_active=not edited_msg,
            )
            try:
                if not edited_msg and model_spec:
                    if explicit_model:
                        remembered_preferences["last_model_id"] = model_spec.id
                    if model_spec.supports_thinking and thinking is not None:
                        remembered_preferences["thinking_mode"] = normalize_thinking(thinking)
                    await write_preferences(db, current_user.id, **remembered_preferences)
                restore_prompt_id = await save_account_prompt(
                    db, session, new_user_msg, edited_msg, preserve_branch=not is_retry, commit=False
                )
            except Exception:
                if not reused_attachments:
                    await delete_stored_attachments(item.get("storage_key") for item in all_user_att_metas)
                raise
            await db.refresh(new_user_msg)
            saved_user_msg_id = str(new_user_msg.id)

        # Fetch prior message history from Postgres (excluding current turn message)
        msg_stmt = (
            select(Message)
            .where(
                (Message.session_id == session.id) & (Message.is_active.is_(True)) &
                (Message.created_at < (existing_turn_msg or new_user_msg).created_at)
            )
            .order_by(Message.created_at.asc())
        )
        msg_res = await db.execute(msg_stmt)
        history = [
            {"role": m.role, "content": m.content, "meta": m.meta or {}, "created_at": m.created_at}
            for m in msg_res.scalars().all()
            if m.role in ["user", "model", "assistant"]
        ]
        db.add(ChatTurnLease(
            session_id=session.id, prompt_id=uuid.UUID(saved_user_msg_id), lease_id=lease_id,
            owns_prompt=existing_turn_msg is None,
            restore_prompt_id=uuid.UUID(restore_prompt_id) if restore_prompt_id else None,
            expires_at=datetime.now(dt_timezone.utc) + timedelta(seconds=15),
        ))
        await db.commit()

    else:
        # GUEST USER: Store in MongoDB
        guest_doc = None
        edited_guest_message = None
        if session_id:
            await lock_guest_session(db, session_id)
            if await guest_session_unavailable(db, session_id):
                raise HTTPException(404, "Session not found")
            before = await get_guest_session(session_id)
            if guest_lease_active(before):
                raise HTTPException(409, "Wait for the reply to finish.")
            if before and before.get("preview_prompt_id"):
                stale_lease = before["preview_prompt_id"]
                if before.get("preview_owns_prompt"):
                    stale_prompt = next((m for m in before.get("messages", []) if m.get("id") == stale_lease), None)
                    if await discard_trailing_guest_user_message(session_id, stale_lease, lease_id=stale_lease):
                        keys = {item.get("storage_key") for item in attachments_from((stale_prompt or {}).get("metadata"))}
                        latest = await get_guest_session(session_id)
                        for message in (latest or {}).get("messages", []):
                            keys.difference_update(item.get("storage_key") for item in attachments_from(message.get("metadata")))
                        await queue_attachment_cleanup(db, keys)
                await release_guest_turn(session_id, stale_lease)
                before = await get_guest_session(session_id)
            if truncate_from_message_id and not skip_save_user_message:
                edited_guest_message = next((m for m in (before or {}).get("messages", [])
                                             if m.get("id") == truncate_from_message_id and m.get("role") == "user"), None)
                guest_doc = await truncate_guest_session_messages(session_id, truncate_from_message_id)
            else:
                guest_doc = before
            if not guest_doc:
                if skip_save_user_message and truncate_from_message_id:
                    raise HTTPException(status_code=404, detail="Session not found")
                # Initialize document if not yet saved
                initial_title = fallback_session_title(raw_display_prompt)
                is_new_session = True
                guest_doc = await create_or_update_guest_session(session_id=session_id, title=initial_title, model=model)
            resolved_session_id = str(guest_doc["_id"])
        else:
            resolved_session_id = str(uuid.uuid4())
            initial_title = fallback_session_title(raw_display_prompt)
            is_new_session = True
            await create_or_update_guest_session(session_id=resolved_session_id, title=initial_title, model=model)

        existing_guest_user = None
        guest_msgs = guest_doc.get("messages", []) if guest_doc else []
        if skip_save_user_message:
            latest = guest_msgs[-1] if guest_msgs else None
            if latest and latest.get("role") in ("model", "assistant") and len(guest_msgs) > 1:
                previous = guest_msgs[-2]
                if previous.get("role") == "user":
                    regenerate_message_id = latest.get("id")
                    existing_guest_user = previous
            elif latest and latest.get("role") == "user":
                existing_guest_user = latest
            if truncate_from_message_id and truncate_from_message_id != regenerate_message_id:
                raise HTTPException(status_code=409, detail="The latest reply changed. Refresh the chat and try again.")

        if existing_guest_user:
            await lease_existing_guest_turn(resolved_session_id, str(lease_id))
            saved_user_msg_id = existing_guest_user.get("id")
            prompt = existing_guest_user.get("content", prompt)
            all_user_att_metas = attachments_from(existing_guest_user.get("metadata"))
            if not image_items:
                image_items = await load_attached_images(existing_guest_user.get("metadata"))
                if not supports_vision and image_items and "[Attached image OCR:" not in prompt:
                    prompt, _ = await _apply_non_vision_image_ocr(prompt, image_items, ocr_fn)
            for m in guest_msgs[:-(2 if regenerate_message_id else 1)]:
                if m.get("role") in ["user", "model", "assistant"]:
                    history.append({"role": m["role"], "content": m["content"], "meta": m.get("metadata") or {}})
        else:
            for m in guest_msgs:
                if m.get("role") in ["user", "model", "assistant"]:
                    history.append({"role": m["role"], "content": m["content"], "meta": m.get("metadata") or {}})
            reused_attachments = bool(edited_guest_message and not raw_images and not raw_files)
            if reused_attachments:
                old_meta = edited_guest_message.get("metadata")
                all_user_att_metas = attachments_from(old_meta)
                image_items = await load_attached_images(old_meta)
                prompt = _reuse_edited_prompt(edited_guest_message.get("content", ""), old_meta, prompt)
                if not supports_vision and image_items and "[Attached image OCR:" not in prompt:
                    prompt, _ = await _apply_non_vision_image_ocr(prompt, image_items, ocr_fn)
            else:
                all_user_att_metas = await _store_chat_uploads(db, None, resolved_session_id, image_items, pending_docs)
            guest_user_meta = {"has_image": bool(image_items)}
            if prompt != raw_display_prompt:
                guest_user_meta["display_content"] = raw_display_prompt
            if all_user_att_metas:
                guest_user_meta["attachment"] = all_user_att_metas[0]
                guest_user_meta["attachments"] = all_user_att_metas
            saved_user_msg_id = str(uuid.uuid4())
            guest_user_turn = {
                "id": saved_user_msg_id,
                "role": "user",
                "content": prompt,
                "metadata": guest_user_meta,
                "created_at": datetime.now(dt_timezone.utc).isoformat()
            }
            try:
                await append_guest_message(
                    session_id=resolved_session_id, message=guest_user_turn, create=False, lease_id=saved_user_msg_id,
                )
                lease_id = uuid.UUID(saved_user_msg_id)
            except Exception:
                if not reused_attachments:
                    await delete_stored_attachments(item.get("storage_key") for item in all_user_att_metas)
                raise
        await db.commit()

    image_items_for_llm = image_items if supports_vision else []
    image_bytes = image_items_for_llm[0]["bytes"] if image_items_for_llm else None
    image_mime = image_items_for_llm[0]["mime_type"] if image_items_for_llm else None
    attachment_metas = [item for item in all_user_att_metas if item.get("is_image")]
    attachment_meta = attachment_metas[0] if attachment_metas else None
    visible_attachments = public_attachments({"attachments": all_user_att_metas}, resolved_session_id, saved_user_msg_id)

    # Set session ID header for frontend to store
    if response:
        response.headers["X-Session-ID"] = resolved_session_id

    # 4. Resolve client timezone (form data > request header > server host local timezone)
    client_tz = timezone or request.headers.get("x-timezone")
    if not client_tz:
        try:
            client_tz = str(datetime.now().astimezone().tzinfo) or "Asia/Kolkata"
        except Exception:
            client_tz = "Asia/Kolkata"

    # 5. Initialize orchestrator and return SSE streaming response
    orchestrator = AgentOrchestrator(
        db=db,
        session_id=resolved_session_id,
        user_id=str(current_user.id) if current_user else None,
        space_id=resolved_space_id,
        model_id=model,
        thinking=thinking,
        provider=provider,
        model_spec=model_spec,
        client_timezone=client_tz,
        prompt_id=saved_user_msg_id,
        memory_excluded=bool(current_user and memory_excluded),
        edited_message_id=restore_prompt_id,
        regenerate_message_id=regenerate_message_id,
        request_id=getattr(request.state, "request_id", None),
    )

    async def event_generator():
        # Deleting this chat cancels the reply (see delete_session).
        stream = active_streams.register(resolved_session_id)
        orchestrator.active_stream = stream
        lease_task = None
        if current_user:
            orchestrator.turn_persistence.lease_id = lease_id
            lease_task = asyncio.create_task(keep_turn_open(uuid.UUID(resolved_session_id), lease_id, stream))
        else:
            orchestrator.turn_persistence.guest_lease_id = str(lease_id)
        title_task: Optional[asyncio.Task] = None
        reply_chunks: List[str] = []
        reply_chars = 0
        turn_completed = False
        user_id_str = str(current_user.id) if current_user else None

        def _start_title_task(reply_preview: str) -> asyncio.Task:
            task = asyncio.create_task(
                generate_and_save_session_title(
                    session_id=resolved_session_id,
                    user_id=user_id_str,
                    user_prompt=raw_display_prompt,
                    assistant_reply=reply_preview,
                    expected_title=initial_title,
                )
            )
            track_background_title_task(task)
            return task

        try:
            yield f"data: {_json.dumps({'type': 'session_init', 'session_id': resolved_session_id, 'user_message_id': saved_user_msg_id, 'attachments': visible_attachments, 'preferences': remembered_preferences})}\n\n"
            async for chunk in orchestrator.run_stream(
                user_prompt=prompt,
                chat_history=history,
                image_bytes=image_bytes,
                image_mime=image_mime,
                image_attachments=image_items_for_llm,
                image_attachment_meta=attachment_meta,
                image_attachment_metas=attachment_metas,
                user_message_already_persisted=True,
                # Stop before any text undoes a new message, never one being regenerated.
                undo_on_stop=not skip_save_user_message,
            ):
                if is_new_session and chunk.startswith("data: "):
                    try:
                        payload = _json.loads(chunk[6:])
                    except Exception:
                        payload = None
                    if isinstance(payload, dict):
                        ev_type = payload.get("type")
                        if ev_type == "token" and title_task is None:
                            token_text = payload.get("text") or ""
                            if token_text:
                                reply_chunks.append(token_text)
                                reply_chars += len(token_text)
                                if reply_chars >= 160:
                                    title_task = _start_title_task("".join(reply_chunks))
                        elif ev_type == "error":
                            if title_task is not None and not title_task.done():
                                title_task.cancel()
                        elif ev_type == "done":
                            turn_completed = True
                            if payload.get("message_id") and not payload.get("stop_reason"):
                                if title_task is None and reply_chunks:
                                    title_task = _start_title_task("".join(reply_chunks))
                                if title_task is not None:
                                    try:
                                        generated_title = await asyncio.wait_for(asyncio.shield(title_task), timeout=2.5)
                                    except Exception:
                                        generated_title = None
                                    if generated_title:
                                        payload["title"] = generated_title
                                        chunk = f"data: {_json.dumps(payload)}\n\n"
                yield chunk
        finally:
            if title_task is not None and not title_task.done() and not turn_completed:
                title_task.cancel()
            active_streams.unregister(stream)
            if lease_task is not None:
                lease_task.cancel()
                with anyio.CancelScope(shield=True):
                    await asyncio.gather(lease_task, return_exceptions=True)
                    try:
                        await release_turn(uuid.UUID(resolved_session_id), lease_id)
                    except Exception as error:
                        logging.getLogger(__name__).warning("Could not release turn lease (%s)", type(error).__name__)
            elif not current_user:
                with anyio.CancelScope(shield=True):
                    try:
                        await release_guest_turn(resolved_session_id, str(lease_id))
                    except Exception as error:
                        logging.getLogger(__name__).warning("Could not release guest lease (%s)", type(error).__name__)

    return StreamingResponse(
        event_generator(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
            "X-Session-ID": resolved_session_id
        }
    )
