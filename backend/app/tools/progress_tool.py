"""Tools for reading and updating Space-scoped learning/project progress."""
import json
import uuid
from typing import Any, Dict, List, Literal, Optional

from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.orchestrator.registry import tool_registry
from app.db.models import Space
from app.services.space_progress import (
    VALID_PROGRESS_LEVELS,
    list_space_progress,
    serialize_progress_item,
    upsert_space_progress,
)


class UpdateSpaceProgressInput(BaseModel):
    topic: str = Field(..., min_length=1, max_length=160, description="Topic or milestone name, e.g. '1.2 Machine Architecture'.")
    level: Literal["planned", "introduced", "practicing", "covered", "independent"] = Field(
        ..., description="Current mastery/progress status."
    )
    section: Optional[str] = Field(default=None, max_length=120, description="Optional module or phase, e.g. 'Phase 1: Memory'.")
    notes: Optional[str] = Field(default=None, max_length=1000, description="Concise summary of what was covered or demonstrated.")
    next_step: Optional[str] = Field(default=None, max_length=300, description="Agreed next exercise, reading, or topic.")
    topic_key: Optional[str] = Field(default=None, max_length=120, description="Existing topic_key from <SpaceProgress> when updating an item.")


class GetSpaceProgressInput(BaseModel):
    section: Optional[str] = Field(default=None, max_length=120, description="Optional section/phase filter.")


async def _owned_active_space(db: AsyncSession, user_id: str, space_id: Optional[str]) -> Optional[Space]:
    if not space_id:
        return None
    try:
        uid = uuid.UUID(str(user_id))
        sid = uuid.UUID(str(space_id))
    except ValueError:
        return None
    return await db.scalar(select(Space).where(Space.id == sid, Space.user_id == uid))


def _normalize_progress_items(
    *,
    topic: Optional[str],
    level: Optional[str],
    section: Optional[str],
    notes: Optional[str],
    next_step: Optional[str],
    topic_key: Optional[str],
    items: Any,
    status_fallback: Any = None,
) -> List[Dict[str, Any]]:
    if isinstance(topic, str) and topic.strip():
        resolved_level = str(level or status_fallback or "introduced").strip().lower()
        return [{
            "topic": topic.strip(),
            "level": resolved_level,
            "section": section,
            "notes": notes,
            "next_step": next_step,
            "topic_key": topic_key,
        }]

    raw = items
    if isinstance(raw, str):
        try:
            raw = json.loads(raw)
        except Exception:
            return []

    if isinstance(raw, dict):
        raw_list: List[Any] = [raw]
    elif isinstance(raw, list):
        raw_list = raw
    else:
        return []

    normalized: List[Dict[str, Any]] = []
    for entry in raw_list:
        if isinstance(entry, BaseModel):
            rec = entry.model_dump()
        elif isinstance(entry, dict):
            rec = dict(entry)
        else:
            continue
        if not rec.get("level") and rec.get("status"):
            rec["level"] = rec["status"]
        if isinstance(rec.get("topic"), str) and rec["topic"].strip():
            normalized.append(rec)
    return normalized


@tool_registry.register(
    name="update_space_progress",
    scope="progress",
    description=(
        "Record or update structured learning/project progress for the current Space. "
        "Reuse existing topic_key or topic names from <SpaceProgress> to update in place."
    ),
    parameters_model=UpdateSpaceProgressInput,
    is_safe=True,
    timeout_seconds=5.0,
)
async def update_space_progress(
    topic: Optional[str] = None,
    level: Optional[str] = None,
    section: Optional[str] = None,
    notes: Optional[str] = None,
    next_step: Optional[str] = None,
    topic_key: Optional[str] = None,
    items: Any = None,
    db: Optional[AsyncSession] = None,
    user_id: Optional[str] = None,
    session_id: Optional[str] = None,
    space_id: Optional[str] = None,
    **kwargs,
) -> Dict[str, Any]:
    if not db or not user_id:
        return {"error": "Database session and authenticated user required."}
    if not space_id:
        return {"error": "Progress tracking is only available inside a Space."}

    space = await _owned_active_space(db, user_id, space_id)
    if not space:
        return {"error": "Space not found."}
    if space.memory_mode == "off":
        return {"status": "DISABLED", "error": "Memory and progress tracking are turned off for this Space."}

    normalized_items = _normalize_progress_items(
        topic=topic,
        level=level,
        section=section,
        notes=notes,
        next_step=next_step,
        topic_key=topic_key,
        items=items,
        status_fallback=kwargs.get("status"),
    )
    if not normalized_items:
        return {"error": "Provide a non-empty 'topic' and valid 'level' (planned, introduced, practicing, covered, independent)."}

    invalid_levels = [
        str(item.get("level") or "")
        for item in normalized_items
        if str(item.get("level") or "").strip().lower() not in VALID_PROGRESS_LEVELS
    ]
    if invalid_levels:
        return {"error": f"Invalid progress level '{invalid_levels[0]}'. Use one of: {', '.join(VALID_PROGRESS_LEVELS)}."}

    saved = await upsert_space_progress(
        db=db,
        user_id=user_id,
        space_id=space.id,
        items=normalized_items,
        source_session_id=session_id,
        fuzzy_match=False,
    )
    if not saved:
        return {"error": "Could not save progress item. Check topic and level."}
    return {
        "status": "UPDATED",
        "count": len(saved),
        "items": [serialize_progress_item(row) for row in saved],
    }


@tool_registry.register(
    name="get_space_progress",
    workspace="runtime",
    scope="progress",
    description="Read the current Space's tracked topics, statuses, notes, and next steps.",
    parameters_model=GetSpaceProgressInput,
    is_safe=True,
    timeout_seconds=5.0,
)
async def get_space_progress(
    section: Optional[str] = None,
    db: Optional[AsyncSession] = None,
    user_id: Optional[str] = None,
    space_id: Optional[str] = None,
    **kwargs,
) -> Dict[str, Any]:
    if not db or not user_id:
        return {"error": "Database session and authenticated user required."}
    if not space_id:
        return {"error": "Progress tracking is only available inside a Space."}

    space = await _owned_active_space(db, user_id, space_id)
    if not space:
        return {"error": "Space not found."}
    if space.memory_mode == "off":
        return {"status": "DISABLED", "count": 0, "items": []}

    rows = await list_space_progress(db, user_id, space.id, section=section, limit=100)
    return {
        "count": len(rows),
        "items": [serialize_progress_item(row) for row in rows],
    }
