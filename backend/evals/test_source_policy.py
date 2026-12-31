import asyncio
from uuid import uuid4
from unittest.mock import AsyncMock

import pytest
from sqlalchemy import delete
from app.db.database import AsyncSessionLocal
from app.db.models import Space, SpaceSource, User
from app.services.source_queue import queue_push, queue_source, source_sync_scheduler
from app.orchestrator.prompts import space_context
from app.orchestrator.retrieval_policy import RetrievalPolicy
from app.orchestrator.tool_executor import ToolExecutor
from app.orchestrator.turn_state import TurnState
from app.orchestrator.loop_limiter import LoopLimiter


async def test_push_does_not_restore_disconnected_source(monkeypatch):
    uid, space_id, sid = uuid4(), uuid4(), uuid4()
    schedule = AsyncMock()
    monkeypatch.setattr(source_sync_scheduler, "schedule", schedule)
    async with AsyncSessionLocal() as db:
        db.add(User(id=uid, email=f"{uid}@example.com", password_hash="test"))
        await db.flush()
        db.add(Space(id=space_id, user_id=uid, name="Queue test"))
        await db.flush()
        src = SpaceSource(id=sid, user_id=uid, space_id=space_id, title="Test", kind="github_repo",
                          config={"owner": str(uid), "repo": "app", "branch": "main"})
        await queue_source(db, src)
    try:
        schedule.assert_awaited_once_with(str(sid), str(uid))
        async with AsyncSessionLocal() as push:
            assert await queue_push(push, str(uid), "app", "other") == 0
            assert await queue_push(push, str(uid), "app", "main") == 1
            async with AsyncSessionLocal.begin() as editor:
                row = await editor.get(SpaceSource, sid, with_for_update=True)
                row.status = "disconnected"
                await editor.flush()
                task = asyncio.create_task(queue_push(push, str(uid), "app", "main"))
                await asyncio.sleep(0.05)
            assert await asyncio.wait_for(task, 5) == 0
            assert (await push.get(SpaceSource, sid)).status == "disconnected"
            assert schedule.await_count == 2
    finally:
        async with AsyncSessionLocal.begin() as db:
            await db.execute(delete(User).where(User.id == uid))


@pytest.mark.parametrize("connected,chunks,files,strict,auto", [
    (True, 0, [], False, True), (True, 3, [], True, True), (False, 0, [], False, True),
    (True, 2, ["a.pdf"], False, True), (True, 2, ["a.pdf"], False, False),
])
def test_space_policy_matrix(connected, chunks, files, strict, auto):
    scope = dict(space_name="Demo", space_instruction="", session_files=[], space_files=files,
                 always_search_kb=auto, strict_kb_only=strict, space_sources=[
                     dict(kind="github_repo", status="ready" if connected else "disconnected",
                          title="demo", chunks_count=chunks)])
    policy = RetrievalPolicy.from_scope(scope, in_space=True)
    executor = ToolExecutor(TurnState(), LoopLimiter(), "u", "s", "space", "p", policy)
    prompt = space_context(scope, policy)
    assert executor.allowed("documents")
    assert executor.allowed("github") == connected
    assert executor.allowed("web") != strict
    assert policy.prefetch == (bool(files) and auto)
    assert ("github_search_code" in prompt) == connected
    assert ("synced GitHub issues" in prompt) == bool(chunks)
    assert ("STRICT KB-ONLY" in prompt) == strict


@pytest.mark.parametrize("strict", [True, False])
def test_session_evidence_can_satisfy_retrieval(strict):
    scope = dict(space_name="Demo", space_instruction="", session_files=["guide.pdf"],
                 space_files=[], strict_kb_only=strict)
    prompt = space_context(scope, RetrievalPolicy.from_scope(scope, in_space=True))
    assert "guide.pdf" in prompt
    assert "without repeating the lookup" in prompt
    assert "indexing is pending" in prompt
    assert ("Answer supported parts" in prompt) == strict
    assert ("label any outside information" in prompt) != strict


def test_strict_empty_space_keeps_source_restriction():
    scope = dict(space_name="Demo", space_instruction="", session_files=[],
                 space_files=[], strict_kb_only=True)
    prompt = space_context(scope, RetrievalPolicy.from_scope(scope, in_space=True))
    assert "STRICT KB-ONLY" in prompt
    assert "attach a source" in prompt
