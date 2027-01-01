"""Regression tests for overlapping syncs and failed writes."""
import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

import pytest

from app.services import source_sync as sync
from evals.test_agent_loop import AgentOrchestrator, ToolThenAnswer


async def test_edit_during_inline_sync_gets_another_pass(monkeypatch):
    started, finish = asyncio.Event(), asyncio.Event()
    calls = []

    async def work(db, *, source_id, user_id, expected_revision):
        calls.append(source_id)
        started.set()
        await finish.wait()

    monkeypatch.setattr(sync, "AsyncSessionLocal", MagicMock())
    monkeypatch.setattr(sync, "sync_space_source", work)
    queue = sync.SourceSyncScheduler(prefer_inline=True)
    await queue.schedule("source", "user", "a")
    await asyncio.wait_for(started.wait(), 2)
    await queue.schedule("source", "user", "b")
    await asyncio.sleep(0)
    finish.set()
    await asyncio.gather(*queue._tasks)
    assert calls == ["source", "source"]


async def test_failed_guest_write_never_reports_done():
    agent = AgentOrchestrator(db=None, session_id="guest", user_id=None, provider=ToolThenAnswer())
    with patch("app.db.guest_sessions.append_guest_turn", AsyncMock(side_effect=RuntimeError("write failed"))):
        events = [event async for event in agent.run_stream("6 times 7")]
    assert events[-1]["type"] == "error"
    assert events[-1]["code"] == "persistence_failed"
    assert not any(event["type"] == "done" for event in events)


async def test_incomplete_repository_snapshot_never_removes_documents(monkeypatch):
    source = SimpleNamespace(config={"owner": "x", "repo": "y"}, connection_id=None, user_id="u", id="s")
    client = AsyncMock()
    client.get_repo.return_value = {"default_branch": "main", "html_url": "repo"}
    client.get_recursive_tree.return_value = {
        "tree": [{"type": "blob", "path": "main.py", "sha": "abc", "size": 4}],
        "truncated": None,
    }
    db = AsyncMock()
    db.execute.return_value = MagicMock()
    monkeypatch.setattr(sync, "resolve_github_access_token", AsyncMock(return_value=None))
    with pytest.raises(ValueError, match="incomplete"):
        await sync._sync_github_repo_source(db, source, github_config=object(), github_client=client)
    db.execute.assert_not_awaited()


async def test_truncated_tree_syncs_as_api_only(monkeypatch):
    source = SimpleNamespace(config={"owner": "x", "repo": "y"}, connection_id=None, user_id="u", id="s", space_id="sp")
    client = AsyncMock()
    client.get_repo.return_value = {"default_branch": "main", "html_url": "repo"}
    client.get_branch_head_sha.return_value = "rev"
    client.get_recursive_tree.return_value = {
        "tree": [{"type": "blob", "path": "main.py", "sha": "abc", "size": 4}],
        "truncated": True,
    }
    db = MagicMock()
    db.execute = AsyncMock(return_value=MagicMock())
    db.scalar = AsyncMock(return_value=0)
    monkeypatch.setattr(sync, "resolve_optional_user_token", AsyncMock(return_value=None))
    await sync._sync_github_repo_source(db, source, github_config=object(), github_client=client)
    assert source.status == "ready"
    assert source.config["retrieval"] == "api_only"
    assert source.config["truncated"] is True


@pytest.mark.parametrize("fail_old_sync", [False, True])
async def test_stale_note_job_cannot_publish_or_fail_a_new_revision(monkeypatch, fail_old_sync):
    """Exercise real transaction boundaries with independent worker and editor sessions."""
    from uuid import uuid4

    from sqlalchemy import delete, select
    from app.db.database import AsyncSessionLocal
    from app.db.models import Document, Space, SpaceSource, User
    from app.services import document_ingest

    uid, space_id, sid = uuid4(), uuid4(), uuid4()
    monkeypatch.setattr(document_ingest, "_embed_chunks_concurrently", AsyncMock())
    async with AsyncSessionLocal.begin() as db:
        db.add(User(id=uid, email=f"{uid}@example.com", password_hash="test"))
        await db.flush()
        db.add(Space(id=space_id, user_id=uid, name="Sync test"))
        await db.flush()
        db.add(SpaceSource(id=sid, user_id=uid, space_id=space_id, title="Note", kind="note",
                           config={"content": "old"}, status="queued"))

    original = sync._sync_note_source

    async def edit_during_ingest(db, snapshot):
        await original(db, snapshot)
        async with AsyncSessionLocal.begin() as editor:
            note = await editor.get(SpaceSource, sid)
            note.config = {"content": "new"}
            note.status = "queued"
        if fail_old_sync:
            raise ValueError("stale job failed")

    try:
        monkeypatch.setattr(sync, "_sync_note_source", edit_during_ingest)
        async with AsyncSessionLocal() as worker:
            await sync.sync_space_source(worker, source_id=str(sid), user_id=str(uid))
        async with AsyncSessionLocal() as db:
            note = await db.get(SpaceSource, sid)
            assert note.status == "queued"
            assert note.config["content"] == "new"
            assert await db.scalar(select(Document).where(Document.source_id == sid)) is None
        monkeypatch.setattr(sync, "_sync_note_source", original)
        async with AsyncSessionLocal() as worker:
            await sync.sync_space_source(worker, source_id=str(sid), user_id=str(uid))
        async with AsyncSessionLocal() as db:
            note = await db.get(SpaceSource, sid)
            assert note.status == "ready"
            assert note.sync_cursor == sync._sha256("new")
            doc = await db.scalar(select(Document).where(Document.source_id == sid))
            assert doc.content_hash == note.sync_cursor
    finally:
        async with AsyncSessionLocal.begin() as db:
            await db.execute(delete(User).where(User.id == uid))


@pytest.mark.parametrize("count", [0, 1, 301])
@pytest.mark.parametrize("with_issues", [True, False])
async def test_repo_sync_lazily_searches_code_without_embedding(monkeypatch, count, with_issues):
    source = SimpleNamespace(config={"owner": "x", "repo": "y"}, connection_id=None, user_id="u",
                             id="s", space_id="space")
    client = AsyncMock()
    client.get_repo.return_value = {
        "default_branch": "main", "html_url": "repo", "owner": "x", "repo": "y", "private": False,
    }
    client.get_branch_head_sha.return_value = "revision"
    source.config["include_issues"] = with_issues
    client.get_recursive_tree.return_value = {
        "tree": [dict(type="blob", path=f"{i}.py", sha=str(i), size=42) for i in range(count)],
        "truncated": False,
    }
    client.list_issues_and_prs.return_value = [dict(
        kind="issue", number=1, title="example", state="open", author="user",
        updated_at="today", body="description", html_url="url",
    )]
    db = MagicMock()
    db.execute = AsyncMock(return_value=MagicMock())
    db.scalar = AsyncMock(return_value=int(with_issues))
    db.flush = AsyncMock()
    monkeypatch.setattr(sync, "resolve_github_access_token", AsyncMock(return_value=None))
    embed = AsyncMock()
    monkeypatch.setattr(sync, "_embed_chunks_concurrently", embed)
    monkeypatch.setattr("app.services.document_ingest._embed_chunks_concurrently", embed)
    await sync._sync_github_repo_source(db, source, github_config=object(), github_client=client)
    assert source.status == "ready" and source.sync_cursor == "revision"
    assert source.item_count == count + int(with_issues)
    assert source.config["retrieval"] == "snapshot"
    assert db.execute.await_args_list[0].args[0].is_delete
    assert db.add_all.called == with_issues
    client.get_blob_text.assert_not_awaited()
    client.get_file_at_ref.assert_not_awaited()
    client.search_code.assert_not_awaited()
    embed.assert_not_awaited()


async def test_tool_scope_applies_to_declaration_and_dispatch():
    from app.orchestrator.loop_limiter import LoopLimiter
    from app.orchestrator.registry import tool_registry
    from app.orchestrator.retrieval_policy import RetrievalPolicy
    from app.orchestrator.tool_executor import ToolExecutor
    from app.orchestrator.turn_state import TurnState

    turn = TurnState(mem_ctx={"memory_enabled": False})
    executor = ToolExecutor(turn, LoopLimiter(max_turns=4), "user", "chat", "space", "prompt",
                            RetrievalPolicy(in_space=True, space_documents=True, strict=True))
    names = {tool.name for tool in executor.declarations()}
    assert "search_knowledge_base" in names
    for name in ("search_web", "fetch_web_page", "remember_fact", "get_space_progress",
                 "search_past_conversations", "repo_list_files", "get_tool_result"):
        assert name not in names
        with pytest.raises(ValueError, match="unavailable"):
            await executor.invoke(tool_registry.get_definition(name), {})
    turn.mem_ctx = {"memory_enabled": True, "allow_history": False}
    names = {tool.name for tool in executor.declarations()}
    assert {"get_space_progress", "remember_fact"} <= names
    assert "search_past_conversations" not in names


def test_ui_spec_budget_is_consistent_within_a_batch():
    from app.orchestrator.loop_limiter import LoopLimiter
    from app.orchestrator.retrieval_policy import RetrievalPolicy
    from app.orchestrator.tool_executor import ToolExecutor
    from app.orchestrator.turn_state import TurnState

    executor = ToolExecutor(TurnState(), LoopLimiter(), None, "session", None, None, RetrievalPolicy())
    offered = executor.declarations()
    spec = {"name": "get_ui_spec", "args": {"tier": "svg"}}
    # Solely free lookups cost 0 rounds
    free_batch = executor.validate_batch([spec], offered, 1, "model")
    assert [call.original for call in free_batch.calls] == [spec]
    assert executor.loop_limiter.current_turn == 0
    # A mixed batch with non-free work costs 1 round regardless of batch size
    calls = [spec, spec, {"name": "calculator", "args": {"expression": "1"}}]
    assert executor.validate_batch(calls, offered, 0, "model").error == "tool_limit"
    batch = executor.validate_batch(calls, offered, 1, "model")
    assert [call.original for call in batch.calls] == calls
    assert executor.loop_limiter.current_turn == 1
    malformed = {"name": "get_ui_spec", "args": "svg"}
    assert executor.validate_batch([malformed], offered, 1, "model").recovery


async def test_stale_guest_lease_returns_nonretryable_error():
    agent = AgentOrchestrator(db=None, session_id="guest", user_id=None, provider=ToolThenAnswer(),
                              prompt_id="old-prompt")
    with patch("app.db.guest_sessions.append_guest_reply", AsyncMock(return_value=False)):
        events = [event async for event in agent.run_stream("6 times 7", user_message_already_persisted=True)]
    assert events[-1]["code"] == "reply_superseded"
    assert events[-1]["retryable"] is False
    assert not any(event["type"] == "done" for event in events)


async def test_authenticated_stream_serializes_saved_and_failed_replies_once():
    import json
    from app.services.chat_turns import ChatTurnPersistence, SaveFailure
    from evals.test_versions import open_chat

    async def stream(chat, **form):
        response = await chat.client.post("/api/chat/stream", data=form, headers=chat.auth)
        assert response.status_code == 200
        assert response.headers["content-type"].startswith("text/event-stream")
        events = [json.loads(line[6:]) for line in response.text.splitlines() if line.startswith("data: ")]
        assert events[0]["type"] == "session_init"
        assert events[0]["session_id"] == response.headers["X-Session-ID"]
        assert any(event["type"] == "token" for event in events)
        return events

    async with open_chat() as chat:
        with patch("app.api.chat.generate_and_save_session_title", AsyncMock(return_value="Saved title")):
            saved = await stream(chat, prompt="first")
        assert saved[-1]["type"] == "done"
        assert saved[-1]["message_id"]
        assert saved[-1]["title"] == "Saved title"
        with patch.object(ChatTurnPersistence, "save_reply", AsyncMock(return_value=SaveFailure.WRITE_FAILED)):
            failed = await stream(chat, prompt="second", session_id=saved[0]["session_id"])
        assert failed[-1]["type"] == "error"
        assert failed[-1]["code"] == "persistence_failed"
        assert failed[-1]["retryable"] is True
        assert not any(event["type"] == "done" for event in failed)
