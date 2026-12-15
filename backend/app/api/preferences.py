import uuid
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.auth import get_current_user
from app.db.database import get_db
from app.db.models import Session, Space, User, UserPreference
from app.services.user_preferences import write_preferences

router = APIRouter(prefix="/preferences", tags=["preferences"])


class PreferencePatch(BaseModel):
    model_config = ConfigDict(extra="forbid")

    theme_mode: Literal["system", "light", "dark"] | None = None
    app_palette: Literal["bw", "mono", "soft", "rich"] | None = None
    accent: Literal["blue", "teal", "green", "amber", "orange", "rose", "purple"] | None = None
    text_size: Literal["small", "default", "large"] | None = None
    show_turn_tokens: bool | None = None


class FavoriteChange(BaseModel):
    pinned: bool


class FavoriteItem(BaseModel):
    kind: Literal["space", "chat"]
    id: uuid.UUID


class FavoriteImport(BaseModel):
    items: list[FavoriteItem] = Field(max_length=500)


async def _owned_ids(db, kind, user_id, ids):
    if not ids:
        return set()
    model = Space if kind == "space" else Session
    return set(await db.scalars(select(model.id).where(model.user_id == user_id, model.id.in_(ids))))


async def _lock_preferences(db, user_id):
    await db.execute(insert(UserPreference).values(user_id=user_id).on_conflict_do_nothing())
    return await db.scalar(select(UserPreference).where(UserPreference.user_id == user_id).with_for_update())


@router.get("")
async def get_preferences(user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    preferences = await db.get(UserPreference, user.id)
    fields = (*PreferencePatch.model_fields, "favorites", "last_model_id", "thinking_mode")
    return {field: getattr(preferences, field, None) for field in fields}


@router.patch("", status_code=204)
async def update_preferences(
    body: PreferencePatch, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db),
):
    await write_preferences(db, user.id, **body.model_dump(exclude_none=True))
    await db.commit()


@router.put("/favorites/import")
async def import_favorites(
    body: FavoriteImport, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db),
):
    preferences = await _lock_preferences(db, user.id)
    if preferences.favorites is None:
        owned = {
            kind: await _owned_ids(db, kind, user.id, [item.id for item in body.items if item.kind == kind])
            for kind in ("chat", "space")
        }
        preferences.favorites = list(dict.fromkeys(
            f"{item.kind}:{item.id}" for item in body.items if item.id in owned[item.kind]
        ))
    favorites = preferences.favorites
    await db.commit()
    return favorites


@router.put("/favorites/{kind}/{item_id}")
async def set_favorite(
    kind: Literal["space", "chat"], item_id: uuid.UUID, body: FavoriteChange,
    user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db),
):
    preferences = await _lock_preferences(db, user.id)
    favorites = preferences.favorites or []
    entry = f"{kind}:{item_id}"
    if body.pinned and entry not in favorites:
        if not await _owned_ids(db, kind, user.id, [item_id]):
            raise HTTPException(404, "Favorite item not found.")
        if len(favorites) >= 500:
            raise HTTPException(409, "Remove a favorite before adding another.")
        preferences.favorites = [*favorites, entry]
    elif not body.pinned:
        preferences.favorites = [item for item in favorites if item != entry]
    favorites = preferences.favorites
    await db.commit()
    return favorites
