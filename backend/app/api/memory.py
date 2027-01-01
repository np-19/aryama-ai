import uuid
from typing import Literal, Optional
from datetime import datetime, timezone
from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select, desc, delete, update

from app.db.database import get_db
from app.db.models import UserMemory, User, Space, MemoryConflict, MemorySessionEvidence, Session
from app.api.auth import get_current_user
from app.core.embeddings import get_embedding
from app.services.memory_service import (
    save_fact_with_arbitration,
    delete_memory_with_tombstone,
)
from app.services.memory_evidence import sync_active_flag
from app.services.space_progress import (
    clear_space_progress,
    list_space_progress,
    serialize_progress_item,
)

router = APIRouter(prefix="/memory", tags=["memory"])


async def _owned_space_uuid(space_id: Optional[str], user_id, db: AsyncSession):
    if space_id is None:
        return None
    try:
        space_uuid = uuid.UUID(space_id)
    except ValueError:
        raise HTTPException(status_code=400, detail="Invalid space ID")
    owned = await db.scalar(
        select(Space.id).where((Space.id == space_uuid) & (Space.user_id == user_id))
    )
    if owned is None:
        raise HTTPException(status_code=404, detail="Space not found")
    return space_uuid

class CreateMemoryRequest(BaseModel):
    fact: str = Field(..., min_length=1, max_length=500)
    category: str = Field(default="preference")
    space_id: Optional[str] = None
    ttl_days: Optional[int] = Field(default=None, ge=1, le=36500)
    is_locked: bool = True

class UpdateMemoryRequest(BaseModel):
    fact: Optional[str] = Field(default=None, min_length=1, max_length=500)
    category: Optional[str] = None
    is_locked: Optional[bool] = None
    space_id: Optional[str] = None  # None can promote space -> global if explicitly indicated
    promote_to_global: Optional[bool] = False

class MemorySettingsRequest(BaseModel):
    memory_enabled: Optional[bool] = None
    memory_learning: Optional[bool] = None
    memory_history: Optional[bool] = None
    memory_share: Optional[bool] = None


class SpaceMemorySettings(BaseModel):
    mode: Literal["default", "space", "off"]

class ResolveConflictRequest(BaseModel):
    action: str = Field(..., description="'accept' to adopt proposed fact, 'dismiss' to discard")
    lock_adopted: bool = True

@router.get("")
@router.get("/")
async def get_memories(
    space_id: Optional[str] = Query(None),
    scope: str = Query("all", description="'all', 'global', or 'space'"),
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db)
):
    """Returns active memories for the authenticated user, filterable by Space or Scope."""
    stmt = (
        select(UserMemory, Space.name.label("space_name"))
        .outerjoin(Space, UserMemory.space_id == Space.id)
        .where(
            (UserMemory.user_id == current_user.id) &
            (UserMemory.status == "active") &
            (UserMemory.is_active == True) &
            ((UserMemory.expires_at.is_(None)) | (UserMemory.expires_at > datetime.now(timezone.utc)))
        )
    )

    if scope == "global":
        stmt = stmt.where(UserMemory.space_id.is_(None))
    elif scope == "space":
        if space_id:
            try:
                sp_uuid = uuid.UUID(space_id)
                stmt = stmt.where(UserMemory.space_id == sp_uuid)
            except ValueError:
                return []
        else:
            stmt = stmt.where(UserMemory.space_id.isnot(None))
    elif space_id:
        try:
            sp_uuid = uuid.UUID(space_id)
            stmt = stmt.where((UserMemory.space_id == sp_uuid) | (UserMemory.space_id.is_(None)))
        except ValueError:
            pass

    stmt = stmt.order_by(desc(UserMemory.is_locked), desc(UserMemory.updated_at))
    res = await db.execute(stmt)
    rows = res.all()

    return [
        {
            "id": str(m.id),
            "fact": m.fact_content,
            "category": m.category,
            "space_id": str(m.space_id) if m.space_id else None,
            "space_name": space_name,
            "source_type": m.source_type,
            "confidence": "confirmed" if m.is_locked or m.source_type == "explicit" else ("supported" if m.evidence_count > 1 else "inferred"),
            "source_session_id": str(m.source_session_id) if m.source_session_id else None,
            "is_locked": bool(m.is_locked),
            "evidence_count": m.evidence_count,
            "expires_at": m.expires_at.isoformat() if m.expires_at else None,
            "last_confirmed_at": m.last_confirmed_at.isoformat() if m.last_confirmed_at else None,
            "created_at": m.created_at.isoformat(),
            "updated_at": m.updated_at.isoformat()
        }
        for m, space_name in rows
    ]

@router.post("")
@router.post("/")
async def create_memory(
    req: CreateMemoryRequest,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db)
):
    """Explicitly adds a memory fact with user lock protection."""
    if not req.fact.strip():
        raise HTTPException(status_code=422, detail="Fact cannot be blank")
    space_uuid = await _owned_space_uuid(req.space_id, current_user.id, db)
    res = await save_fact_with_arbitration(
        db=db,
        user_id=current_user.id,
        fact=req.fact,
        category=req.category,
        space_id=space_uuid,
        source_type="explicit",
        is_locked=req.is_locked,
        ttl_days=req.ttl_days
    )
    if res.get("status") == "INVALID_SCOPE":
        raise HTTPException(status_code=404, detail=res.get("error", "Space not found"))
    await db.commit()
    return res

@router.get("/settings")
async def get_memory_settings(current_user: User = Depends(get_current_user)):
    return {key: getattr(current_user, key) for key in MemorySettingsRequest.model_fields}


@router.patch("/settings")
async def update_memory_settings(
    req: MemorySettingsRequest,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db)
):
    for key, value in req.model_dump(exclude_none=True).items():
        setattr(current_user, key, value)
    await db.commit()
    return await get_memory_settings(current_user)


@router.get("/spaces/{space_id}")
async def space_settings(space_id: str, current_user: User = Depends(get_current_user),
                         db: AsyncSession = Depends(get_db)):
    sid = await _owned_space_uuid(space_id, current_user.id, db)
    space = await db.get(Space, sid)
    rows = await list_space_progress(db, current_user.id, sid, limit=50)
    if rows:
        return {"mode": space.memory_mode, "progress": [serialize_progress_item(r) for r in rows]}
    progress = await db.scalars(select(Session.learning_progress).where(
        Session.user_id == current_user.id, Session.space_id == sid,
        Session.memory_excluded.is_(False), Session.learning_progress != []
    ).order_by(Session.updated_at.desc()).limit(20))
    topics: dict[str, dict] = {}
    for entries in progress:
        for entry in entries:
            topics.setdefault(entry["topic"].casefold(), entry)
    return {"mode": space.memory_mode, "progress": list(topics.values())}


@router.patch("/spaces/{space_id}")
async def change_space_settings(space_id: str, req: SpaceMemorySettings,
                                current_user: User = Depends(get_current_user),
                                db: AsyncSession = Depends(get_db)):
    sid = await _owned_space_uuid(space_id, current_user.id, db)
    space = await db.get(Space, sid)
    space.memory_mode = req.mode
    await db.commit()
    return {"mode": space.memory_mode}


@router.delete("/all")
async def clear_memories(confirm: Literal["clear"], current_user: User = Depends(get_current_user),
                         db: AsyncSession = Depends(get_db)):
    uid = current_user.id
    await db.execute(delete(MemoryConflict).where(MemoryConflict.user_id == uid))
    await db.execute(delete(UserMemory).where(UserMemory.user_id == uid))
    await db.execute(update(Session).where(Session.user_id == uid).values(
        memory_excluded=True, learning_progress=[], updated_at=Session.updated_at))
    await db.execute(update(Space).where(Space.user_id == uid).values(
        compiled_space_profile="", profile_dirty=False, updated_at=Space.updated_at))
    await clear_space_progress(db, uid)
    current_user.compiled_memory_profile = ""
    await db.commit()
    return {"status": "CLEARED"}


@router.patch("/{memory_id}")
async def update_memory(
    memory_id: str,
    req: UpdateMemoryRequest,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db)
):
    """Updates fact text, lock status, category, or promotes space memory to global."""
    try:
        mid = uuid.UUID(memory_id)
    except ValueError:
        raise HTTPException(status_code=400, detail="Invalid memory ID")

    stmt = select(UserMemory).where((UserMemory.id == mid) & (UserMemory.user_id == current_user.id))
    mem = (await db.execute(stmt)).scalar_one_or_none()
    if not mem:
        raise HTTPException(status_code=404, detail="Memory not found")

    target_space_id = None
    if not req.promote_to_global and req.space_id is not None:
        target_space_id = await _owned_space_uuid(req.space_id, current_user.id, db)
    if req.fact is not None and not req.fact.strip():
        raise HTTPException(status_code=422, detail="Fact cannot be blank")
    if req.fact is not None:
        clean_fact = req.fact.strip()
        if clean_fact != mem.fact_content:
            mem.fact_content = clean_fact
            mem.embedding = await get_embedding(clean_fact)
            mem.source_type = "explicit"
            mem.source_session_id = None
            mem.evidence_count = 1
            await db.execute(delete(MemorySessionEvidence).where(MemorySessionEvidence.memory_id == mid))
            await db.execute(delete(MemoryConflict).where(MemoryConflict.existing_memory_id == mid))
    if req.category is not None:
        mem.category = req.category
    if req.is_locked is not None:
        mem.is_locked = req.is_locked
    if req.promote_to_global:
        mem.space_id = None
    elif req.space_id is not None:
        mem.space_id = target_space_id

    mem.updated_at = datetime.now(timezone.utc)
    # Fix #11: ensure is_active always reflects status (guards against prior drift)
    sync_active_flag(mem)

    await db.commit()
    return {
        "status": "UPDATED",
        "id": str(mem.id),
        "fact": mem.fact_content,
        "category": mem.category,
        "is_locked": mem.is_locked,
        "space_id": str(mem.space_id) if mem.space_id else None
    }

@router.delete("/{memory_id}")
async def delete_memory(
    memory_id: str,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
    everywhere: bool = False,
):
    """Permanently erases this memory and its supporting evidence."""
    success = await delete_memory_with_tombstone(db, current_user.id, memory_id,
        None if everywhere else 365, forget_everywhere=everywhere)
    if not success:
        raise HTTPException(status_code=404, detail="Memory not found")
    await db.commit()
    return {"status": "ERASED", "id": memory_id}

@router.get("/conflicts")
async def get_memory_conflicts(
    space_id: Optional[str] = Query(None),
    scope: Optional[str] = Query(None),
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db)
):
    """Lists pending memory conflicts where auto-extraction disagreed with locked explicit memories."""
    stmt = (
        select(MemoryConflict, UserMemory.fact_content.label("existing_fact"), UserMemory.category.label("existing_category"))
        .join(UserMemory, MemoryConflict.existing_memory_id == UserMemory.id)
        .where(
            (MemoryConflict.user_id == current_user.id) &
            (MemoryConflict.status == "pending")
        )
    )
    if scope == "global":
        stmt = stmt.where(MemoryConflict.proposed_space_id.is_(None) & UserMemory.space_id.is_(None))
    elif space_id:
        try:
            sp_uuid = uuid.UUID(space_id)
            stmt = stmt.where((MemoryConflict.proposed_space_id == sp_uuid) | (UserMemory.space_id == sp_uuid))
        except ValueError:
            return []
    elif scope == "space":
        stmt = stmt.where((MemoryConflict.proposed_space_id.isnot(None)) | (UserMemory.space_id.isnot(None)))

    stmt = stmt.order_by(desc(MemoryConflict.created_at))
    rows = (await db.execute(stmt)).all()
    return [
        {
            "id": str(c.id),
            "existing_memory_id": str(c.existing_memory_id),
            "existing_fact": existing_fact,
            "existing_category": existing_category,
            "proposed_fact": c.proposed_fact,
            "proposed_category": c.proposed_category,
            "proposed_space_id": str(c.proposed_space_id) if c.proposed_space_id else None,
            "created_at": c.created_at.isoformat()
        }
        for c, existing_fact, existing_category in rows
    ]

@router.post("/conflicts/{conflict_id}/resolve")
async def resolve_memory_conflict(
    conflict_id: str,
    req: ResolveConflictRequest,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db)
):
    try:
        cid = uuid.UUID(conflict_id)
    except ValueError:
        raise HTTPException(status_code=400, detail="Invalid conflict ID")

    stmt = select(MemoryConflict).where((MemoryConflict.id == cid) & (MemoryConflict.user_id == current_user.id))
    conflict = (await db.execute(stmt.with_for_update().execution_options(populate_existing=True))).scalar_one_or_none()
    if not conflict:
        raise HTTPException(status_code=404, detail="Conflict not found")
    if conflict.status != "pending":
        raise HTTPException(status_code=400, detail=f"Conflict already {conflict.status}")
    if req.action not in ("accept", "dismiss"):
        raise HTTPException(status_code=400, detail="Action must be 'accept' or 'dismiss'")

    if req.action == "accept":
        space_id = conflict.proposed_space_id
        if space_id:
            await _owned_space_uuid(str(space_id), current_user.id, db)
        now = datetime.now(timezone.utc)
        existing = await db.scalar(select(UserMemory).where(
            UserMemory.id == conflict.existing_memory_id,
            UserMemory.user_id == current_user.id, UserMemory.space_id == space_id,
            UserMemory.status == "active", UserMemory.is_active.is_(True),
            UserMemory.superseded_by_id.is_(None),
            UserMemory.expires_at.is_(None) | (UserMemory.expires_at > now),
        ).with_for_update().execution_options(populate_existing=True))
        if not existing:
            raise HTTPException(status_code=409, detail="Original memory is no longer active")
        # The explicit decision is final. The embedding worker fills the vector
        # after commit, so no provider is awaited while holding either row lock.
        adopted = UserMemory(
            user_id=current_user.id, space_id=space_id, fact_content=conflict.proposed_fact,
            category=conflict.proposed_category, source_type="explicit", is_locked=req.lock_adopted,
        )
        db.add(adopted)
        await db.flush()
        existing.status = "superseded"
        sync_active_flag(existing)
        existing.superseded_by_id = adopted.id
        res = {
            "status": "SAVED", "decision": "REPLACE", "memory_id": str(adopted.id),
            "fact": adopted.fact_content, "category": adopted.category,
            "space_id": str(space_id) if space_id else None, "source_session_id": None,
            "superseded_memories": [str(existing.id)],
        }
        conflict.status = "accepted"
        await db.commit()
        return {"status": "RESOLVED", "action": "accepted", "result": res}

    conflict.status = "dismissed"
    await db.commit()
    return {"status": "RESOLVED", "action": "dismissed"}
