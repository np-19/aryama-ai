from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from uuid import UUID, uuid4
from unittest.mock import AsyncMock

import pytest
from fastapi import HTTPException
from sqlalchemy import create_engine, event
from sqlalchemy.orm import Session
from sqlalchemy.schema import CreateTable

from app.api.chat import list_sessions, list_sessions_page
from app.api.chat_search import search_conversations
from app.db.models import Document, Session as ChatSession, Space


class AsyncReads:
    def __init__(self, session: Session):
        self.session = session

    async def execute(self, statement):
        return self.session.execute(statement)

    async def scalar(self, statement):
        return self.session.scalar(statement)


@pytest.fixture
def paged_workspace():
    engine = create_engine("sqlite://")
    owner = SimpleNamespace(id=uuid4())
    other_id = uuid4()
    now = datetime.now(timezone.utc)

    with engine.begin() as conn:
        for model in (Space, ChatSession, Document):
            conn.execute(CreateTable(model.__table__))
        conn.exec_driver_sql(
            "CREATE TABLE messages (id UUID PRIMARY KEY, session_id UUID NOT NULL, role TEXT, content TEXT)"
        )

    with Session(engine) as db:
        space_a = Space(user_id=owner.id, name="Alpha", updated_at=now)
        space_b = Space(user_id=owner.id, name="Beta", updated_at=now)
        db.add_all([space_a, space_b])
        db.flush()

        # Quick chats: 5 with content (two sharing an exact tie updated_at), plus 1 empty
        tie_ts = now - timedelta(minutes=2)
        quick_sessions = [
            ChatSession(id=UUID(f"a0000000-0000-0000-0000-00000000000{i}"), user_id=owner.id, title=f"Quick {i}", updated_at=tie_ts if i in (2, 3) else now - timedelta(minutes=i))
            for i in range(1, 6)
        ]
        empty_quick = ChatSession(user_id=owner.id, title="Empty Quick", updated_at=now)
        # Space chats: 4 with content in space_a, 1 in space_b, 1 other user's chat in space_a
        space_sessions = [
            ChatSession(user_id=owner.id, space_id=space_a.id, title=f"Alpha {i}", updated_at=now - timedelta(minutes=10 + i))
            for i in range(1, 5)
        ]
        other_space_chat = ChatSession(user_id=owner.id, space_id=space_b.id, title="Beta 1", updated_at=now)
        foreign_chat = ChatSession(user_id=other_id, space_id=space_a.id, title="Foreign", updated_at=now)

        # Session backed only by a document (should count as non-empty)
        doc_only_quick = ChatSession(user_id=owner.id, title="Doc-backed Quick", updated_at=now - timedelta(minutes=6))

        db.add_all([*quick_sessions, empty_quick, *space_sessions, other_space_chat, foreign_chat, doc_only_quick])
        db.flush()

        for s in [*quick_sessions, *space_sessions, other_space_chat, foreign_chat]:
            db.connection().exec_driver_sql(
                "INSERT INTO messages VALUES (?, ?, ?, ?)",
                (uuid4().hex, s.id.hex, "user", f"Hello {s.title}"),
            )
        db.add(
            Document(
                user_id=owner.id,
                session_id=doc_only_quick.id,
                filename="notes.txt",
                file_type="text",
                created_at=now,
            )
        )
        db.commit()

        queries = []

        @event.listens_for(engine, "before_cursor_execute")
        def count_statements(conn, cursor, statement, parameters, context, executemany):
            queries.append(statement)

        yield AsyncReads(db), owner, space_a.id, queries

    engine.dispose()


@pytest.mark.asyncio
async def test_session_id_filter_returns_only_visible_requested_chats(paged_workspace):
    db, owner, _, _ = paged_workspace
    sessions_by_title = {
        session.title: session.id for session in db.session.query(ChatSession).all()
    }
    titles = ("Quick 1", "Alpha 1", "Empty Quick", "Foreign")
    result = await list_sessions(
        limit=None,
        space_id=None,
        quick_only=False,
        current_user=owner,
        db=db,
        ids=[sessions_by_title[title] for title in titles],
    )
    assert [item["title"] for item in result] == ["Quick 1", "Alpha 1"]
    assert result[1]["space_name"] == "Alpha"


@pytest.mark.asyncio
async def test_sessions_page_quick_only_cursor_pagination_and_ties(paged_workspace):
    db, owner, _, queries = paged_workspace

    collected_ids = []
    collected_titles = []
    cursor = None
    for page_idx in range(3):
        before = len(queries)
        page = await list_sessions_page(
            limit=2,
            cursor=cursor,
            space_id=None,
            quick_only=True,
            current_user=owner,
            db=db,
        )
        assert len(queries) - before == 1
        assert "total" not in page
        assert len(page["items"]) == 2
        collected_ids.extend(item["id"] for item in page["items"])
        collected_titles.extend(item["title"] for item in page["items"])
        if page_idx < 2:
            assert page["has_more"] is True
            assert page["next_cursor"]
        else:
            assert page["has_more"] is False
            assert page["next_cursor"] is None
        cursor = page["next_cursor"]

    assert len(set(collected_ids)) == 6
    assert "Empty Quick" not in collected_titles
    assert "Alpha 1" not in collected_titles
    assert "Doc-backed Quick" in collected_titles
    # Both tie timestamps at minutes=2 appear cleanly in descending id order without skips
    idx_3 = collected_titles.index("Quick 3")
    idx_2 = collected_titles.index("Quick 2")
    assert idx_3 < idx_2


@pytest.mark.asyncio
async def test_sessions_page_space_scope_and_invalid_cursor(paged_workspace):
    db, owner, space_a_id, _ = paged_workspace

    page1 = await list_sessions_page(
        limit=2,
        cursor=None,
        space_id=space_a_id,
        quick_only=False,
        current_user=owner,
        db=db,
    )
    assert "total" not in page1
    assert page1["has_more"] is True
    assert [item["title"] for item in page1["items"]] == ["Alpha 1", "Alpha 2"]

    page2 = await list_sessions_page(
        limit=2,
        cursor=page1["next_cursor"],
        space_id=space_a_id,
        quick_only=False,
        current_user=owner,
        db=db,
    )
    assert page2["has_more"] is False
    assert page2["next_cursor"] is None
    assert [item["title"] for item in page2["items"]] == ["Alpha 3", "Alpha 4"]

    with pytest.raises(HTTPException) as exc:
        await list_sessions_page(
            limit=2,
            cursor="not-a-valid-cursor",
            space_id=space_a_id,
            quick_only=False,
            current_user=owner,
            db=db,
        )
    assert exc.value.status_code == 400


@pytest.mark.asyncio
async def test_title_search_uses_the_same_quick_chat_visibility_as_history(paged_workspace, monkeypatch):
    db, owner, _, queries = paged_workspace
    monkeypatch.setattr("app.api.chat_search.get_embedding", AsyncMock(return_value=None))

    page = await list_sessions_page(limit=20, cursor=None, space_id=None, quick_only=True, current_user=owner, db=db)
    start_idx = len(queries)
    matches = await search_conversations(
        q="Quick", limit=20, space_id=None, quick_only=True, current_user=owner, db=db,
    )

    assert {item["session_id"] for item in matches} == {item["id"] for item in page["items"]}
    # Joined Message queries (ilike_stmt) must not run redundant EXISTS(SELECT 1 FROM messages/documents)
    msg_queries = [stmt for stmt in queries[start_idx:] if "FROM messages" in stmt and "JOIN" in stmt]
    assert msg_queries
    assert all("EXISTS" not in stmt for stmt in msg_queries)
