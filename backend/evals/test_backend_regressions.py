"""Failure boundaries where concurrent requests or stream closure change the outcome."""
import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

import httpx
import pytest

from app.core import embeddings
from app.orchestrator.agent import AgentOrchestrator
from app.orchestrator.loop_limiter import LoopLimiter
from app.orchestrator.retrieval_policy import RetrievalPolicy
from app.orchestrator.tool_executor import ToolExecutor
from app.orchestrator.turn_state import TurnState
from app.providers.models import LLMChunk, LLMChunkType
from app.services import source_sync as sync
from evals.test_agent_loop import ToolThenAnswer


@pytest.mark.parametrize("close_early", [False, True])
@pytest.mark.parametrize("failure", ["provider", "budget"])
async def test_error_is_terminal_before_delivery(close_early, failure):
    class Broken(ToolThenAnswer):
        async def stream_chat(self, **kwargs):
            yield LLMChunk(type=LLMChunkType.TOKEN, text="partial answer")
            if failure == "provider":
                yield LLMChunk(type=LLMChunkType.ERROR, error="provider failed")
            else:
                yield LLMChunk(type=LLMChunkType.TOOL_CALL, tool_call={
                    "name": "calculator", "args": {"expression": "1"}, "id": "c1",
                })

    agent = AgentOrchestrator(db=None, session_id="guest", user_id=None, provider=Broken())
    agent.loop_limiter.max_turns = 0
    persistence = agent.turn_persistence
    persistence.save_reply = AsyncMock(return_value="saved")
    persistence.discard_unanswered_prompt = AsyncMock()
    stream = agent.run_stream("hello", user_message_already_persisted=True)
    events = []
    async for event in stream:
        events.append(event["type"])
        if close_early and event["type"] == "error":
            await stream.aclose()
            break
    assert events[-1] == "error"
    persistence.save_reply.assert_not_awaited()
    persistence.discard_unanswered_prompt.assert_awaited_once()


def test_invalid_spec_cannot_claim_free_lookup():
    executor = ToolExecutor(TurnState(), LoopLimiter(1), None, "s", None, None, RetrievalPolicy())
    invalid = {"name": "get_ui_spec", "args": {"tier": "unknown"}}
    batch = executor.validate_batch([invalid], executor.declarations(), 1, "model")
    assert not batch.calls and batch.recovery
    assert executor.loop_limiter.current_turn == 1


async def test_older_success_cannot_clear_new_cooldown(monkeypatch):
    started, release = asyncio.Event(), asyncio.Event()

    async def post(url, headers, json):
        request = httpx.Request("POST", url)
        if json["input"] == ["older"]:
            started.set()
            await release.wait()
            return httpx.Response(200, json={"data": [{"embedding": [1]}]}, request=request)
        return httpx.Response(429, headers={"retry-after": "45"}, request=request)

    client = SimpleNamespace(post=AsyncMock(side_effect=post))
    monkeypatch.setattr(embeddings, "_get_http_client", lambda: client)
    monkeypatch.setattr(embeddings.settings, "CLOUDFLARE_ACCOUNT_ID", "test")
    monkeypatch.setattr(embeddings.settings, "CLOUDFLARE_API_TOKEN", "test")
    embeddings.reset_embeddings_rate_limit()
    try:
        first = asyncio.create_task(embeddings.get_embedding("older"))
        await asyncio.wait_for(started.wait(), 2)
        assert await embeddings.get_embedding("newer") is None
        release.set()
        assert await first == [1]
        assert await embeddings.get_embedding("third") is None
        assert client.post.await_count == 2
    finally:
        release.set()
        embeddings.reset_embeddings_rate_limit()


@pytest.mark.parametrize("content", ["", "   ", "binary\x00"])
async def test_changed_file_without_searchable_content_removes_old_document(monkeypatch, content):
    source = SimpleNamespace(config={"owner": "x", "repo": "y"}, connection_id=None, user_id="u",
                             id="s", space_id="space")
    client = AsyncMock()
    client.get_repo.return_value = dict(default_branch="main", html_url="repo", owner="x", repo="y", private=False)
    client.get_branch_head_sha.return_value = "new"
    client.get_recursive_tree.return_value = {
        "tree": [dict(type="blob", path="old.py", sha="changed", size=len(content))],
        "truncated": False,
    }
    client.get_blob_text.return_value = content
    files, issues = MagicMock(), MagicMock()
    files.fetchall.return_value = [SimpleNamespace(external_path="old.py", content_hash="old", id="previous")]
    issues.fetchall.return_value = []
    db = AsyncMock()
    db.execute.side_effect = lambda stmt: files if "github_file" in stmt.compile().params.values() else issues
    db.scalar.return_value = 0
    monkeypatch.setattr(sync, "resolve_github_access_token", AsyncMock(return_value=None))
    with patch.object(sync, "ingest_source_document", AsyncMock()) as ingest:
        await sync._sync_github_repo_source(db, source, github_config=object(), github_client=client)
    ingest.assert_not_awaited()
    client.get_blob_text.assert_not_awaited()
    client.get_file_at_ref.assert_not_awaited()
    client.search_code.assert_not_awaited()
    deletes = [call.args[0] for call in db.execute.await_args_list if call.args[0].is_delete]
    assert len(deletes) == 1
    assert {"github_file", source.id, source.user_id} <= set(deletes[0].compile().params.values())


async def test_disconnect_during_save_waits_for_one_write():
    agent = AgentOrchestrator(db=None, session_id="guest", user_id=None, provider=ToolThenAnswer())
    started, release = asyncio.Event(), asyncio.Event()

    async def save(**kwargs):
        started.set()
        await release.wait()
        return "saved"

    agent.turn_persistence.save_reply = AsyncMock(side_effect=save)
    agent.turn_persistence.discard_unanswered_prompt = AsyncMock()

    async def consume():
        return [event async for event in agent.run_stream("6 times 7")]

    task = asyncio.create_task(consume())
    await asyncio.wait_for(started.wait(), 5)
    task.cancel()
    await asyncio.sleep(0)
    assert not task.done()
    release.set()
    with pytest.raises(asyncio.CancelledError):
        await task
    agent.turn_persistence.save_reply.assert_awaited_once()
    agent.turn_persistence.discard_unanswered_prompt.assert_not_awaited()


@pytest.mark.parametrize("fail_at", ["refresh", "commit", "second_upload", "cancel"])
async def test_account_preparation_cleans_only_new_files(fail_at, tmp_path, monkeypatch):
    from uuid import uuid4
    from sqlalchemy import select
    from app.core.config import settings
    from app.db.database import AsyncSessionLocal
    from app.db.models import User, Session, Message
    from app.services import chat_preparation as preparation

    monkeypatch.setattr(settings, "PRIVATE_UPLOADS_DIR", tmp_path)
    monkeypatch.setattr(settings, "R2_BUCKET_NAME", "")
    image = {"filename": "test.png", "bytes": b"content", "mime_type": "image/png"}
    images = [image, image] if fail_at == "second_upload" else [image]
    monkeypatch.setattr(preparation, "_read_uploads", AsyncMock(return_value=("hi", "hi", images, [], None)))
    spec = SimpleNamespace(supports_vision=True, supports_thinking=False, id="test")
    monkeypatch.setattr(preparation, "resolve_model", AsyncMock(return_value=(ToolThenAnswer(), spec)))
    save = preparation.save_attachment
    created = []

    async def record(*args, **kwargs):
        if created:
            raise RuntimeError("second_upload")
        meta = await save(*args, **kwargs)
        created.append(meta["storage_key"])
        return meta

    monkeypatch.setattr(preparation, "save_attachment", record)
    previous = await save("existing.png", b"existing")
    uid = uuid4()
    async with AsyncSessionLocal() as db:
        user = User(id=uid, email=f"{uid}@example.com", password_hash="test")
        db.add(user)
        await db.flush()
        refresh = db.refresh

        async def refresh_or_fail(obj, *args, **kwargs):
            if isinstance(obj, Message) and fail_at == "refresh":
                raise RuntimeError("refresh")
            await refresh(obj, *args, **kwargs)

        monkeypatch.setattr(db, "refresh", refresh_or_fail)
        error = asyncio.CancelledError if fail_at == "cancel" else RuntimeError
        monkeypatch.setattr(db, "commit", AsyncMock(side_effect=error(fail_at)))
        with pytest.raises(error, match=fail_at):
            await preparation.prepare_chat(
                db, user, prompt="hi", session_id=None, space_id=None, model="test", thinking="off",
                temporary_memory=False, raw_images=[image], raw_files=[], truncate_from_message_id=None,
                skip_save_user_message=False, is_retry=False,
            )
        await db.rollback()
        assert await db.scalar(select(Session.id).where(Session.user_id == uid)) is None
    assert len(created) == 1
    assert not (tmp_path / created[0].split(":", 1)[1]).exists()
    assert (tmp_path / previous["storage_key"].split(":", 1)[1]).read_bytes() == b"existing"


async def test_failed_upload_deletion_is_queued_for_retry(monkeypatch):
    from app.services import chat_preparation as preparation

    monkeypatch.setattr(preparation, "delete_stored_attachments", AsyncMock(return_value={"removed"}))
    monkeypatch.setattr(preparation, "AsyncSessionLocal", MagicMock())
    queue = AsyncMock()
    monkeypatch.setattr(preparation, "queue_attachment_cleanup", queue)
    with pytest.raises(RuntimeError, match="write failed"):
        async with preparation._pending_uploads() as stored:
            stored.extend([{"storage_key": "removed"}, {"storage_key": "unavailable"}])
            raise RuntimeError("write failed")
    queue.assert_awaited_once()
    assert queue.await_args.args[1] == {"unavailable"}


@pytest.mark.parametrize("close_at", ["session_init", "token", "error"])
async def test_sse_close_finalizes_before_releasing_lease(close_at, monkeypatch):
    from app.api import chat
    from app.services.chat_turns import ChatTurnPersistence
    from fastapi import Request
    from uuid import uuid4

    class Broken(ToolThenAnswer):
        async def stream_chat(self, **kwargs):
            yield LLMChunk(type=LLMChunkType.TOKEN, text="partial")
            yield LLMChunk(type=LLMChunkType.ERROR, error="failed")

    prepared = SimpleNamespace(
        resolved_session_id=str(uuid4()), saved_user_msg_id=str(uuid4()), lease_id=uuid4(),
        resolved_space_id=None, model=None, thinking=None, provider=Broken(), model_spec=None,
        restore_prompt_id=None, regenerate_message_id=None, prompt="hi", history=[],
        image_items=[], supports_vision=False, all_user_att_metas=[], is_new_session=False, remembered_preferences={},
    )
    monkeypatch.setattr(chat, "prepare_chat", AsyncMock(return_value=prepared))
    monkeypatch.setattr(chat, "enforce_guest_rate_limit", lambda ip: None)
    actions = []

    async def save(self, **kwargs):
        actions.append(kwargs["stop_reason"])
        return "saved"

    async def discard(self):
        actions.append("discarded")

    async def release(*args):
        actions.append("released")

    monkeypatch.setattr(ChatTurnPersistence, "save_reply", save)
    monkeypatch.setattr(ChatTurnPersistence, "discard_unanswered_prompt", discard)
    monkeypatch.setattr(chat, "release_guest_turn", release)
    response = await chat.chat_stream(
        Request({"type": "http", "headers": []}), prompt="hi", current_user=None, db=None,
        images=[], files=[], image=None, file=None, timezone="UTC", skip_save_user_message=False,
    )
    async for event in response.body_iterator:
        if f'"type": "{close_at}"' in event:
            await response.body_iterator.aclose()
            break
    assert actions == ["stopped" if close_at == "token" else "discarded", "released"]


async def test_validated_execution_keeps_original_signed_arguments():
    executor = ToolExecutor(TurnState(), LoopLimiter(1), "user", "s", None, None, RetrievalPolicy())
    raw = {"id": "call", "name": "search_web", "gemini_thought_signature": "test",
           "args": {"query": "example", "num_results": "2"}}
    batch = executor.validate_batch([raw], executor.declarations(), 1, "model")
    assert batch.calls[0].original["args"]["num_results"] == "2"
    with patch.object(executor, "invoke", AsyncMock(return_value=[])) as invoke, \
         patch.object(executor, "record_tool_audit", AsyncMock()):
        events = [event async for event in executor.execute(batch.calls, set())]
    assert events[-1]["type"] == "tool_end"
    assert invoke.await_args.args[1] == {"query": "example", "num_results": 2}
    assert executor.loop_limiter.remaining == 0


async def test_knowledge_rankings_retain_scope_and_interleave_unique_hits():
    from app.services.knowledge_retrieval import KnowledgeRetrieval

    def hit(doc):
        return {"document": doc, "content": doc, "page": 1}

    search = AsyncMock(side_effect=[[], [hit("A"), hit("B")], [hit("A"), hit("C"), hit("D")]])
    plan = dict(mode="search", queries=["one", "two"], document_name="A", page_start=None, page_end=None)
    db = object()
    with patch("app.tools.file_search.search_knowledge_base", search):
        rows = await KnowledgeRetrieval("s", "user", "space")._retrieve(db, plan, "prompt", 3)
    assert rows == [hit("A"), hit("B"), hit("C")]
    assert [call.kwargs.get("document_name") for call in search.await_args_list] == ["A", None, "A"]
    for call in search.await_args_list:
        assert call.kwargs["user_id"] == "user"
        assert call.kwargs["space_id"] == "space"
        assert call.kwargs["session_id"] == "s"
        assert call.kwargs["db"] is db


async def test_background_cooldown_rechecks_extensions(monkeypatch):
    cooldown = embeddings.EmbeddingCooldown(until=3, consecutive=1)
    clock = SimpleNamespace(now=0)
    delays = []

    async def sleep(delay):
        delays.append(delay)
        clock.now += delay
        if len(delays) == 1:
            cooldown.until = 7

    monkeypatch.setattr(embeddings, "time", SimpleNamespace(monotonic=lambda: clock.now))
    monkeypatch.setattr(embeddings, "asyncio", SimpleNamespace(sleep=sleep))
    assert await cooldown.ready(None)
    assert delays == [3, 4]


async def test_provider_exception_discards_new_prompt_once():
    class Raises(ToolThenAnswer):
        async def stream_chat(self, **kwargs):
            yield LLMChunk(type=LLMChunkType.TOKEN, text="partial")
            raise RuntimeError("connection lost")

    agent = AgentOrchestrator(db=None, session_id="guest", user_id=None, provider=Raises())
    agent.turn_persistence.discard_unanswered_prompt = AsyncMock()
    agent.turn_persistence.save_reply = AsyncMock()
    with pytest.raises(RuntimeError, match="connection lost"):
        async for _ in agent.run_stream("hi", user_message_already_persisted=True):
            pass
    agent.turn_persistence.discard_unanswered_prompt.assert_awaited_once()
    agent.turn_persistence.save_reply.assert_not_awaited()


@pytest.mark.parametrize("append_fails", [True, False])
async def test_guest_upload_ownership_transfers_at_mongo_append(monkeypatch, append_fails):
    from app.services import chat_preparation as preparation

    image = {"filename": "test.png", "bytes": b"content", "mime_type": "image/png"}
    monkeypatch.setattr(preparation, "_read_uploads", AsyncMock(return_value=("hi", "hi", [image], [], None)))
    monkeypatch.setattr(preparation, "resolve_model", AsyncMock(return_value=(
        ToolThenAnswer(), SimpleNamespace(supports_vision=True),
    )))
    monkeypatch.setattr(preparation, "create_or_update_guest_session", AsyncMock())
    monkeypatch.setattr(preparation, "save_attachment", AsyncMock(return_value={"storage_key": "new"}))
    cleanup = AsyncMock(return_value={"new"})
    monkeypatch.setattr(preparation, "delete_stored_attachments", cleanup)
    append = AsyncMock(side_effect=RuntimeError("append") if append_fails else None)
    monkeypatch.setattr(preparation, "append_guest_message", append)
    db = AsyncMock()
    db.commit.side_effect = RuntimeError("commit")
    with pytest.raises(RuntimeError, match="append" if append_fails else "commit"):
        await preparation.prepare_chat(
            db, None, prompt="hi", session_id=None, space_id=None, model="test", thinking=None,
            temporary_memory=False, raw_images=[image], raw_files=[], truncate_from_message_id=None,
            skip_save_user_message=False, is_retry=False,
        )
    append.assert_awaited_once()
    if append_fails:
        cleanup.assert_awaited_once_with({"new"})
    else:
        cleanup.assert_not_awaited()
