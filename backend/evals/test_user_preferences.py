from types import SimpleNamespace
from uuid import uuid4

import pytest
from fastapi import HTTPException
from pydantic import ValidationError
from sqlalchemy import create_engine
from sqlalchemy.orm import Session
from sqlalchemy.schema import CreateTable

from app.api.preferences import (
    FavoriteChange, FavoriteImport, FavoriteItem, PreferencePatch,
    get_preferences, import_favorites, set_favorite, update_preferences,
)
from app.db.models import Space
from app.services.user_preferences import write_preferences


class AsyncSessionAdapter:
    def __init__(self, db):
        self.db = db

    async def execute(self, statement):
        return self.db.execute(statement)

    async def scalar(self, statement):
        return self.db.scalar(statement)

    async def scalars(self, statement):
        return self.db.scalars(statement)

    async def get(self, model, key):
        return self.db.get(model, key)

    async def commit(self):
        self.db.commit()


@pytest.fixture
def accounts():
    engine = create_engine("sqlite://")
    with engine.begin() as conn:
        conn.execute(CreateTable(Space.__table__))
        conn.exec_driver_sql("""
            CREATE TABLE user_preferences (
                user_id UUID PRIMARY KEY, theme_mode TEXT, app_palette TEXT, accent TEXT,
                text_size TEXT, show_turn_tokens BOOLEAN, favorites JSON, last_model_id TEXT,
                thinking_mode TEXT
            )
        """)
    owner = SimpleNamespace(id=uuid4())
    other = SimpleNamespace(id=uuid4())
    with Session(engine) as db:
        owned = [Space(user_id=owner.id, name=name) for name in ("First", "Second")]
        private = Space(user_id=other.id, name="Private")
        db.add_all([*owned, private])
        db.commit()
        yield AsyncSessionAdapter(db), owner, other, [item.id for item in owned], private.id
    engine.dispose()


@pytest.mark.asyncio
async def test_partial_patches_and_chat_updates_persist_independently(accounts):
    db, owner, other, _, _ = accounts
    assert (await get_preferences(owner, db))["theme_mode"] is None
    await update_preferences(PreferencePatch(theme_mode="dark", text_size="large"), owner, db)
    await write_preferences(db, owner.id, last_model_id="model", thinking_mode="deep")
    await db.commit()
    await update_preferences(PreferencePatch(show_turn_tokens=True), owner, db)
    result = await get_preferences(owner, db)
    assert result["theme_mode"] == "dark"
    assert result["text_size"] == "large"
    assert result["show_turn_tokens"] is True
    assert (result["last_model_id"], result["thinking_mode"]) == ("model", "deep")
    assert all(value is None for value in (await get_preferences(other, db)).values())
    await write_preferences(db, owner.id, last_model_id=None)
    await db.commit()
    assert (await get_preferences(owner, db))["last_model_id"] is None
    with pytest.raises(ValidationError):
        PreferencePatch(theme_mode="invalid")
    with pytest.raises(ValidationError):
        PreferencePatch(last_model_id="cannot change via settings patch")


@pytest.mark.asyncio
async def test_favorites_preserve_order_migrate_once_and_require_ownership(accounts):
    db, owner, other, (first, second), private = accounts
    imported = FavoriteImport(items=[FavoriteItem(kind="space", id=item) for item in (second, private, second)])
    assert await import_favorites(imported, owner, db) == [f"space:{second}"]
    assert await import_favorites(FavoriteImport(items=[]), owner, db) == [f"space:{second}"]
    assert await set_favorite("space", first, FavoriteChange(pinned=True), owner, db) == [
        f"space:{second}", f"space:{first}",
    ]
    assert await set_favorite("space", second, FavoriteChange(pinned=False), owner, db) == [f"space:{first}"]
    assert (await get_preferences(owner, db))["favorites"] == [f"space:{first}"]
    assert (await get_preferences(other, db))["favorites"] is None
    with pytest.raises(HTTPException) as error:
        await set_favorite("space", private, FavoriteChange(pinned=True), owner, db)
    assert error.value.status_code == 404
