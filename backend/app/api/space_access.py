import uuid
from typing import Any, Dict, Optional
from fastapi import HTTPException
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select

from app.db.models import Space, SpaceSource


async def _get_owned_space(space_id: str, user_id, db: AsyncSession) -> Space:
    try:
        sid = uuid.UUID(str(space_id))
    except ValueError:
        raise HTTPException(status_code=400, detail="Invalid space ID")

    res = await db.execute(
        select(Space).where((Space.id == sid) & (Space.user_id == user_id))
    )
    space = res.scalar_one_or_none()
    if not space:
        raise HTTPException(status_code=404, detail="Space not found")
    return space


def _serialize_source(row: SpaceSource, document_id: Optional[str] = None) -> Dict[str, Any]:
    out = {
        "id": str(row.id),
        "space_id": str(row.space_id),
        "connection_id": str(row.connection_id) if row.connection_id else None,
        "kind": row.kind,
        "title": row.title,
        "config": row.config or {},
        "status": row.status,
        "sync_cursor": row.sync_cursor,
        "item_count": int(row.item_count or 0),
        "error_message": row.error_message,
        "last_synced_at": row.last_synced_at.isoformat() if row.last_synced_at else None,
        "created_at": row.created_at.isoformat(),
        "updated_at": row.updated_at.isoformat(),
    }
    if document_id:
        out["document_id"] = document_id
    return out
