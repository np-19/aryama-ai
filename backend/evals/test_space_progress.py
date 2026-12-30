"""Tests for Space-scoped progress tracking, context injection, branch preservation, and REST APIs."""
from contextlib import nullcontext
from datetime import datetime, timezone
import json
from unittest.mock import Mock, patch
from uuid import uuid4

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy import select

from app.api import chat as chat_api, memory, spaces
from app.db.branches import invalidate_summaries
from app.db.database import AsyncSessionLocal
from app.db.models import (
    EpisodeSummary,
    Message,
    Session as DbSession,
    Space,
    SpaceProgress,
    User,
    UserMemory,
)
from app.orchestrator import agent
from app.services import memory_context
from app.orchestrator.registry import tool_registry
from app.tools.progress_tool import get_space_progress, update_space_progress
from app.workers import memory_worker


@pytest.fixture
async def space_env():
    async with AsyncSessionLocal() as db:
        user = User(
            email=f"{uuid4()}@example.com",
            password_hash="test",
            memory_enabled=True,
            memory_learning=False,
            memory_history=True,
        )
        db.add(user)
        await db.flush()
        space = Space(user_id=user.id, name="Systems Programming")
        db.add(space)
        await db.flush()
        chat = DbSession(user_id=user.id, space_id=space.id, title="Phase 1")
        db.add(chat)
        await db.commit()
        uid = user.id
        try:
            yield db, user, space, chat
        finally:
            await db.rollback()
            existing = await db.get(User, uid)
            if existing:
                await db.delete(existing)
                await db.commit()


@pytest.mark.asyncio
async def test_progress_tools_work_when_memory_learning_is_off(space_env):
    db, user, space, chat = space_env
    assert user.memory_learning is False

    res = await update_space_progress(
        items=[
            {
                "topic": "1.1 Data Representation",
                "level": "covered",
                "section": "Phase 1",
                "notes": "Two's complement and IEEE 754.",
                "next_step": "1.2 Machine Architecture",
            }
        ],
        db=db,
        user_id=str(user.id),
        session_id=str(chat.id),
        space_id=str(space.id),
    )
    assert res["status"] == "UPDATED"
    assert res["count"] == 1
    key = res["items"][0]["topic_key"]

    # Updating with same topic_key updates in place without duplicating.
    res2 = await update_space_progress(
        items=[
            {
                "topic": "1.1 Data Representation",
                "topic_key": key,
                "level": "independent",
                "next_step": "1.3 Compilation Toolchain",
            }
        ],
        db=db,
        user_id=str(user.id),
        session_id=str(chat.id),
        space_id=str(space.id),
    )
    assert res2["items"][0]["level"] == "independent"
    assert res2["items"][0]["notes"] == "Two's complement and IEEE 754."

    listed = await get_space_progress(db=db, user_id=str(user.id), space_id=str(space.id))
    assert listed["count"] == 1
    assert listed["items"][0]["next_step"] == "1.3 Compilation Toolchain"

    # Outside a Space -> clear error
    outside = await update_space_progress(
        items=[{"topic": "Standalone", "level": "introduced"}],
        db=db,
        user_id=str(user.id),
        space_id=None,
    )
    assert "error" in outside

    # Space memory off -> rejected
    space.memory_mode = "off"
    await db.flush()
    disabled = await update_space_progress(
        items=[{"topic": "1.2 Machine Architecture", "level": "introduced"}],
        db=db,
        user_id=str(user.id),
        space_id=str(space.id),
    )
    assert disabled["status"] == "DISABLED"


@pytest.mark.asyncio
async def test_build_memory_context_injects_progress_and_confirmed_project_facts_on_non_resume_prompt(space_env):
    db, user, space, chat = space_env
    await update_space_progress(
        items=[
            {
                "topic": "1.2 Machine Architecture",
                "level": "covered",
                "section": "Phase 1",
                "next_step": "1.3 Compilation Toolchain",
            }
        ],
        db=db,
        user_id=str(user.id),
        session_id=str(chat.id),
        space_id=str(space.id),
    )
    db.add(
        UserMemory(
            user_id=user.id,
            space_id=space.id,
            category="project",
            source_type="explicit",
            fact_content="Goal is mastering CMake and systems programming",
        )
    )
    await db.commit()

    orchestrator = agent.AgentOrchestrator(db, str(chat.id), str(user.id), str(space.id), provider=Mock())
    with patch.object(memory_context, "AsyncSessionLocal", return_value=nullcontext(db)):
        ctx = await orchestrator.memory.load("explain pointers")

    assert "1.2 Machine Architecture" in ctx["space_progress"]
    assert "1.3 Compilation Toolchain" in ctx["space_progress"]
    assert "Goal is mastering CMake and systems programming" in ctx["space_profile"]


@pytest.mark.asyncio
async def test_invalidate_summaries_preserves_progress_after_cursor(space_env):
    db, user, space, chat = space_env
    chat.last_summarized_turn_seq = 2
    chat.learning_progress = [{"topic": "Lists", "level": "practicing", "next": "Slicing"}]
    db.add(
        EpisodeSummary(
            session_id=chat.id,
            user_id=user.id,
            start_turn_seq=1,
            end_turn_seq=2,
            summary_content="Covered lists.",
        )
    )
    m3 = Message(session_id=chat.id, user_id=user.id, turn_seq=3, role="user", content="Later question")
    db.add(m3)
    await db.flush()

    await invalidate_summaries(db, chat, [m3])
    assert chat.learning_progress == [{"topic": "Lists", "level": "practicing", "next": "Slicing"}]

    m2 = Message(session_id=chat.id, user_id=user.id, turn_seq=2, role="user", content="Earlier edited")
    db.add(m2)
    await db.flush()
    await invalidate_summaries(db, chat, [m2])
    assert chat.learning_progress == []


@pytest.mark.asyncio
async def test_worker_passes_existing_progress_and_fuzzy_merges_near_duplicates(space_env):
    db, user, space, chat = space_env
    user.memory_learning = True
    await update_space_progress(
        items=[{"topic": "Python sequence unpacking", "level": "practicing", "next_step": "Slicing"}],
        db=db,
        user_id=str(user.id),
        session_id=str(chat.id),
        space_id=str(space.id),
    )
    db.add_all([
        Message(session_id=chat.id, user_id=user.id, role="user", content="I solved starred unpacking", turn_seq=1, memory_access="local"),
        Message(session_id=chat.id, user_id=user.id, role="model", content="Great job!", turn_seq=1, memory_access="local"),
    ])
    await db.commit()

    captured = {}
    payload = json.dumps({
        "summary": "User practiced starred sequence unpacking.",
        "progress": [
            {"topic": "Python Sequence Unpacking with Starred Targets", "level": "independent", "next": "Comprehensions"}
        ],
        "global_facts": [],
    })

    async def fake_llm(*, contents, **kwargs):
        captured["contents"] = contents
        return payload

    with patch.object(memory_worker, "generate_with_gemini_fallback", side_effect=fake_llm), \
         patch.object(memory_worker, "get_embedding", return_value=None):
        res = await memory_worker.summarize_episode_block(str(chat.id), str(user.id), force_idle=True, db=db)

    assert res == "User practiced starred sequence unpacking."
    assert "<ExistingSpaceProgress>" in captured["contents"]
    assert "Python sequence unpacking" in captured["contents"]

    rows = (await db.scalars(select(SpaceProgress).where(SpaceProgress.space_id == space.id))).all()
    assert len(rows) == 1
    assert rows[0].level == "independent"
    assert rows[0].next_step == "Comprehensions"


@pytest.mark.asyncio
async def test_space_progress_rest_endpoints_and_clear_all(space_env):
    db, user, space, _ = space_env
    other = User(email=f"{uuid4()}@example.com", password_hash="test")
    db.add(other)
    await db.flush()
    other_space = Space(user_id=other.id, name="Other")
    db.add(other_space)
    await db.commit()

    api = FastAPI()
    api.include_router(spaces.router, prefix="/api")
    api.include_router(memory.router, prefix="/api")

    async def get_user():
        return user

    async def get_db():
        return db

    api.dependency_overrides.update({
        spaces.get_current_user: get_user,
        spaces.get_db: get_db,
        memory.get_current_user: get_user,
        memory.get_db: get_db,
    })

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=api), base_url="http://test") as client:
        # Other user's space is forbidden/404
        assert (await client.get(f"/api/spaces/{other_space.id}/progress")).status_code == 404

        created = await client.post(
            f"/api/spaces/{space.id}/progress",
            json={
                "topic": "1.3 Compilation Toolchain",
                "level": "introduced",
                "section": "Phase 1",
                "notes": "Preprocessor & linker",
                "next_step": "Write CMakeLists.txt",
            },
        )
        assert created.status_code == 201
        pid = created.json()["id"]

        listed = await client.get(f"/api/spaces/{space.id}/progress")
        assert listed.status_code == 200
        assert len(listed.json()["items"]) == 1

        patched = await client.patch(
            f"/api/spaces/{space.id}/progress/{pid}",
            json={"level": "covered", "next_step": "1.4 Assembly"},
        )
        assert patched.status_code == 200
        assert patched.json()["level"] == "covered"
        assert patched.json()["next_step"] == "1.4 Assembly"

        mem_space = await client.get(f"/api/memory/spaces/{space.id}")
        assert mem_space.status_code == 200
        assert mem_space.json()["progress"][0]["topic"] == "1.3 Compilation Toolchain"

        assert (await client.delete(f"/api/spaces/{space.id}/progress/{pid}")).status_code == 200
        assert (await client.get(f"/api/spaces/{space.id}/progress")).json()["items"] == []

        # Clear all memory also clears space_progress
        await client.post(
            f"/api/spaces/{space.id}/progress",
            json={"topic": "1.4 Assembly", "level": "planned"},
        )
        assert (await client.delete("/api/memory/all?confirm=clear")).status_code == 200
        assert (await client.get(f"/api/spaces/{space.id}/progress")).json()["items"] == []

    await db.delete(other)
    await db.commit()


@pytest.mark.asyncio
async def test_update_space_progress_flat_schema_and_argument_handling(space_env):
    db, user, space, chat = space_env
    decls = {d["name"]: d for d in tool_registry.list_gemini_declarations()}
    decl = decls["update_space_progress"]
    props = decl["parameters"]["properties"]
    assert "items" not in props
    assert props["topic"]["type"] == "STRING"
    assert props["level"]["type"] == "STRING"
    assert set(props["level"]["enum"]) == {"planned", "introduced", "practicing", "covered", "independent"}
    assert {"section", "notes", "next_step", "topic_key"} <= set(props.keys())
    assert set(decl["parameters"]["required"]) == {"topic", "level"}

    # Flat scalar call (primary LLM tool-call format)
    flat = await update_space_progress(
        topic="Data Representation",
        level="introduced",
        section="Phase 1",
        notes="CSAPP Chapter 2",
        next_step="Two's complement",
        db=db,
        user_id=str(user.id),
        session_id=str(chat.id),
        space_id=str(space.id),
    )
    assert flat["status"] == "UPDATED"
    assert flat["count"] == 1
    assert flat["items"][0]["topic"] == "Data Representation"

    # Legacy JSON-string items fallback
    json_res = await update_space_progress(
        items='[{"topic": "Data Representation", "level": "practicing", "next_step": "IEEE 754"}]',
        db=db,
        user_id=str(user.id),
        session_id=str(chat.id),
        space_id=str(space.id),
    )
    assert json_res["status"] == "UPDATED"
    assert json_res["items"][0]["level"] == "practicing"

    # Invalid string items returns clean error dict instead of raising
    bad = await update_space_progress(
        items="- topic: invalid yaml",
        db=db,
        user_id=str(user.id),
        session_id=str(chat.id),
        space_id=str(space.id),
    )
    assert "error" in bad


@pytest.mark.asyncio
async def test_deleting_chat_deletes_its_progress_but_keeps_other_chats_and_manual_items(space_env):
    db, user, space, chat1 = space_env
    chat2 = DbSession(user_id=user.id, space_id=space.id, title="Phase 2")
    db.add(chat2)
    await db.flush()

    # Manual item (source_session_id = None)
    await spaces.upsert_space_progress(
        db=db,
        user_id=user.id,
        space_id=space.id,
        items=[{"topic": "Manual Roadmap Item", "level": "planned"}],
        source_session_id=None,
    )
    # Chat 1 progress
    await update_space_progress(
        topic="1.1 Data Representation",
        level="covered",
        db=db,
        user_id=str(user.id),
        session_id=str(chat1.id),
        space_id=str(space.id),
    )
    # Chat 2 progress
    await update_space_progress(
        topic="2.1 Process Scheduling",
        level="introduced",
        db=db,
        user_id=str(user.id),
        session_id=str(chat2.id),
        space_id=str(space.id),
    )
    await db.commit()

    api = FastAPI()
    api.include_router(chat_api.router, prefix="/api")

    async def get_user():
        return user

    async def get_db():
        return db

    api.dependency_overrides.update({
        chat_api.get_current_user_optional: get_user,
        chat_api.get_db: get_db,
    })

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=api), base_url="http://test") as client:
        resp = await client.delete(f"/api/chat/sessions/{chat1.id}")
        assert resp.status_code == 200
        assert resp.json()["cleanup"]["deleted_progress"] == 1

    remaining = (await db.scalars(
        select(SpaceProgress).where(SpaceProgress.space_id == space.id).order_by(SpaceProgress.topic)
    )).all()
    assert [row.topic for row in remaining] == ["2.1 Process Scheduling", "Manual Roadmap Item"]


@pytest.mark.asyncio
async def test_multi_session_progress_rollback_on_chat_delete(space_env):
    db, user, space, chat1 = space_env
    chat2 = DbSession(user_id=user.id, space_id=space.id, title="Phase 2")
    db.add(chat2)
    await db.flush()

    api = FastAPI()
    api.include_router(chat_api.router, prefix="/api")
    api.include_router(spaces.router, prefix="/api")

    async def get_user():
        return user

    async def get_db():
        return db

    api.dependency_overrides.update({
        chat_api.get_current_user_optional: get_user,
        chat_api.get_db: get_db,
        spaces.get_current_user: get_user,
        spaces.get_db: get_db,
    })

    # Case 1: Chat 1 creates -> Chat 2 updates -> Delete Chat 2 reverts to Chat 1
    await update_space_progress(
        topic="1.1 Data Representation",
        level="introduced",
        section="Phase 1",
        notes="Bits and bytes",
        next_step="Two's complement",
        db=db,
        user_id=str(user.id),
        session_id=str(chat1.id),
        space_id=str(space.id),
    )
    await update_space_progress(
        topic="1.1 Data Representation",
        level="covered",
        notes="Mastered two's complement",
        next_step="IEEE 754",
        db=db,
        user_id=str(user.id),
        session_id=str(chat2.id),
        space_id=str(space.id),
    )
    # Case 2: Manual UI item -> Chat 2 updates -> Delete Chat 2 reverts to manual
    manual = await spaces.upsert_space_progress(
        db=db,
        user_id=user.id,
        space_id=space.id,
        items=[{"topic": "Manual Topic", "level": "planned", "notes": "Initial manual note"}],
        source_session_id=None,
    )
    manual_id = manual[0].id
    await update_space_progress(
        topic="Manual Topic",
        level="practicing",
        notes="Practiced in chat 2",
        db=db,
        user_id=str(user.id),
        session_id=str(chat2.id),
        space_id=str(space.id),
    )
    # Exclusive Chat 1 item for checking exclusive_session_id
    await update_space_progress(
        topic="Exclusive Chat 1",
        level="introduced",
        db=db,
        user_id=str(user.id),
        session_id=str(chat1.id),
        space_id=str(space.id),
    )
    await db.commit()

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=api), base_url="http://test") as client:
        listed_before = (await client.get(f"/api/spaces/{space.id}/progress")).json()["items"]
        by_topic_before = {item["topic"]: item for item in listed_before}
        assert by_topic_before["Exclusive Chat 1"]["exclusive_session_id"] == str(chat1.id)
        assert by_topic_before["1.1 Data Representation"]["exclusive_session_id"] is None
        assert by_topic_before["Manual Topic"]["exclusive_session_id"] is None

        # Delete Chat 2 -> both shared topics revert to Chat 1 / Manual
        del2 = await client.delete(f"/api/chat/sessions/{chat2.id}")
        assert del2.status_code == 200
        assert del2.json()["cleanup"]["deleted_progress"] == 0
        assert del2.json()["cleanup"]["reverted_progress"] == 2

        listed_after_c2 = (await client.get(f"/api/spaces/{space.id}/progress")).json()["items"]
        by_topic_after_c2 = {item["topic"]: item for item in listed_after_c2}
        assert by_topic_after_c2["1.1 Data Representation"]["level"] == "introduced"
        assert by_topic_after_c2["1.1 Data Representation"]["notes"] == "Bits and bytes"
        assert by_topic_after_c2["1.1 Data Representation"]["next_step"] == "Two's complement"
        assert by_topic_after_c2["1.1 Data Representation"]["exclusive_session_id"] == str(chat1.id)
        assert by_topic_after_c2["Manual Topic"]["level"] == "planned"
        assert by_topic_after_c2["Manual Topic"]["notes"] == "Initial manual note"
        assert by_topic_after_c2["Manual Topic"]["source_session_id"] is None

        # Case 3: Chat 1 creates -> Manual UI PATCH -> Delete Chat 1 preserves manual edit
        await client.patch(
            f"/api/spaces/{space.id}/progress/{by_topic_after_c2['1.1 Data Representation']['id']}",
            json={"level": "independent"},
        )
        del1 = await client.delete(f"/api/chat/sessions/{chat1.id}")
        assert del1.status_code == 200
        assert del1.json()["cleanup"]["deleted_progress"] == 1  # Exclusive Chat 1
        assert del1.json()["cleanup"]["reverted_progress"] == 0

        listed_after_c1 = (await client.get(f"/api/spaces/{space.id}/progress")).json()["items"]
        by_topic_after_c1 = {item["topic"]: item for item in listed_after_c1}
        assert "Exclusive Chat 1" not in by_topic_after_c1
        assert by_topic_after_c1["1.1 Data Representation"]["level"] == "independent"
        assert by_topic_after_c1["1.1 Data Representation"]["source_session_id"] is None
        assert by_topic_after_c1["Manual Topic"]["id"] == str(manual_id)
