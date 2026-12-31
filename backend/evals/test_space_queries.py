from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from uuid import uuid4

import pytest
from pydantic import ValidationError
from sqlalchemy import create_engine, event
from sqlalchemy.orm import Session
from sqlalchemy.schema import CreateTable

from app.api.spaces import SpaceCreateRequest, SpaceUpdateRequest, create_space, get_space_detail, list_spaces, update_space
from app.db.models import Document, Session as ChatSession, Space, SpaceSource, StoredFile


class AsyncTestSession:
    def __init__(self, session):
        self.session = session

    async def execute(self, statement):
        return self.session.execute(statement)

    async def scalars(self, statement):
        return self.session.scalars(statement)

    async def scalar(self, statement):
        return self.session.scalar(statement)

    def add(self, model):
        self.session.add(model)

    async def commit(self):
        self.session.commit()

    async def refresh(self, model):
        self.session.refresh(model)


@pytest.fixture
def workspace():
    engine = create_engine("sqlite://")
    owner = SimpleNamespace(id=uuid4())
    other_id = uuid4()
    now = datetime.now(timezone.utc)
    with engine.begin() as conn:
        for model in (Space, ChatSession, SpaceSource, Document, StoredFile):
            conn.execute(CreateTable(model.__table__))
        conn.exec_driver_sql("CREATE TABLE messages (id UUID PRIMARY KEY, session_id UUID NOT NULL)")
        conn.exec_driver_sql("CREATE TABLE document_chunks (id UUID PRIMARY KEY, document_id UUID NOT NULL)")

    with Session(engine) as db:
        older = Space(user_id=owner.id, name="Older", updated_at=now - timedelta(days=1))
        current = Space(user_id=owner.id, name="Current", updated_at=now)
        private = Space(user_id=other_id, name="Private", updated_at=now)
        db.add_all([older, current, private])
        db.flush()
        earlier_chat = ChatSession(user_id=owner.id, space_id=current.id, title="Earlier", updated_at=now - timedelta(minutes=1))
        latest_chat = ChatSession(user_id=owner.id, space_id=current.id, title="Latest", updated_at=now)
        db.add_all([
            earlier_chat,
            latest_chat,
            ChatSession(user_id=owner.id, space_id=current.id, title="Empty", updated_at=now + timedelta(minutes=1)),
            ChatSession(user_id=owner.id, title="Quick Chat"),
            ChatSession(user_id=other_id, space_id=current.id, title="Other user's chat"),
        ])
        first = Document(user_id=owner.id, space_id=current.id, filename="first.txt", file_type="text", created_at=now)
        empty = Document(user_id=owner.id, space_id=current.id, filename="empty.txt", file_type="text", created_at=now - timedelta(minutes=1))
        db.add_all([first, empty, Document(user_id=other_id, space_id=current.id, filename="private.txt", file_type="text")])
        db.flush()
        for chat in (earlier_chat, latest_chat):
            db.connection().exec_driver_sql("INSERT INTO messages VALUES (?, ?)", (uuid4().hex, chat.id.hex))
        for _ in range(2):
            db.connection().exec_driver_sql("INSERT INTO document_chunks VALUES (?, ?)", (uuid4().hex, first.id.hex))
        current_id = current.id
        db.commit()

        queries = []

        @event.listens_for(engine, "before_cursor_execute")
        def count_statements(conn, cursor, statement, parameters, context, executemany):
            queries.append(statement)

        yield AsyncTestSession(db), owner, current_id, queries
    engine.dispose()


@pytest.mark.asyncio
async def test_space_index_returns_one_owned_chat_per_space(workspace):
    db, owner, _, queries = workspace
    spaces = await list_spaces(current_user=owner, db=db)

    assert [space["name"] for space in spaces] == ["Current", "Older"]
    assert spaces[0]["latest_chat"]["title"] == "Latest"
    assert spaces[0]["file_count"] == 2
    assert "sessions" not in spaces[0]
    assert spaces[1]["latest_chat"] is None
    assert spaces[1]["file_count"] == 0
    assert len(queries) == 1


@pytest.mark.asyncio
async def test_space_detail_counts_chunks_in_the_file_query(workspace):
    db, owner, space_id, queries = workspace
    space = await get_space_detail(str(space_id), current_user=owner, db=db)

    assert [(doc["filename"], doc["chunks_count"]) for doc in space["files"]] == [
        ("first.txt", 2),
        ("empty.txt", 0),
    ]
    assert [chat["title"] for chat in space["sessions"]] == ["Latest", "Earlier"]
    assert space["sessions_has_more"] is False
    assert len(queries) == 4


@pytest.mark.asyncio
async def test_space_icons_default_and_persist_across_edits(workspace):
    db, owner, existing_id, _ = workspace
    existing = await get_space_detail(str(existing_id), current_user=owner, db=db)
    assert existing["space"]["icon"] == "folder"

    created = await create_space(SpaceCreateRequest(name="Design", icon="palette"), current_user=owner, db=db)
    assert created["icon"] == "palette"

    await update_space(created["id"], SpaceUpdateRequest(name="Brand design"), current_user=owner, db=db)
    renamed = await get_space_detail(created["id"], current_user=owner, db=db)
    assert renamed["space"]["icon"] == "palette"

    updated = await update_space(created["id"], SpaceUpdateRequest(icon="rocket"), current_user=owner, db=db)
    assert updated["icon"] == "rocket"
    spaces = await list_spaces(current_user=owner, db=db)
    assert next(space for space in spaces if space["id"] == created["id"])["icon"] == "rocket"


@pytest.mark.parametrize("request_model", [SpaceCreateRequest, SpaceUpdateRequest])
def test_space_icon_rejects_unknown_keys(request_model):
    with pytest.raises(ValidationError, match="icon"):
        request_model(name="Design", icon="custom-svg")


@pytest.mark.asyncio
async def test_space_default_model_can_be_set_or_cleared(workspace, monkeypatch):
    async def available_models(db, user_id):
        return [SimpleNamespace(id="model-one")]

    monkeypatch.setattr("app.api.spaces.available_models", available_models)
    db, owner, space_id, _ = workspace
    updated = await update_space(str(space_id), SpaceUpdateRequest(default_model_id="model-one"), owner, db)
    assert updated["default_model_id"] == "model-one"
    assert (await get_space_detail(str(space_id), owner, db))["space"]["default_model_id"] == "model-one"
    assert (await update_space(str(space_id), SpaceUpdateRequest(name="Edited"), owner, db))["default_model_id"] == "model-one"
    assert (await update_space(str(space_id), SpaceUpdateRequest(default_model_id=None), owner, db))["default_model_id"] is None


@pytest.mark.asyncio
async def test_space_persists_instructions_up_to_30000_characters(workspace):
    db, owner, _, _ = workspace
    original = "a" * 30_000
    created = await create_space(
        SpaceCreateRequest(name="Research", system_instruction=original), owner, db,
    )
    assert created["system_instruction"] == original

    replacement = "b" * 30_000
    await update_space(created["id"], SpaceUpdateRequest(system_instruction=replacement), owner, db)
    detail = await get_space_detail(created["id"], owner, db)
    assert detail["space"]["system_instruction"] == replacement


@pytest.mark.parametrize("request_model", [SpaceCreateRequest, SpaceUpdateRequest])
def test_space_rejects_instructions_over_30000_characters(request_model):
    with pytest.raises(ValidationError, match="at most 30000 characters"):
        request_model(name="Research", system_instruction="x" * 30_001)
