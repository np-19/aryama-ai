import uuid

from datetime import datetime, timezone as dt_timezone
from collections import defaultdict
from typing import Annotated, Optional, List
from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import and_, desc, or_, select

from app.db.database import get_db
from app.db.chat_history import visible_chat_session
from app.db.models import Session as DbSession, Message, User, Space
from app.api.auth import get_current_user_optional


router = APIRouter()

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
