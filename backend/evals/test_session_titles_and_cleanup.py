"""Tests for empty-session cleanup on failed/stopped first turns and AI session title generation."""
import uuid
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

import pytest

from app.db.mongo import discard_trailing_guest_user_message
from app.services.chat_turns import ChatTurnPersistence, save_account_prompt
from app.services.session_titles import (
    fallback_session_title,
    generate_and_save_session_title,
    sanitize_generated_title,
)


def test_fallback_session_title():
    assert fallback_session_title("") == "New Chat"
    assert fallback_session_title("   \n\t  ") == "New Chat"
    assert fallback_session_title("Explain Postgres MVCC in detail please now") == "Explain Postgres MVCC in detail please"


def test_sanitize_generated_title():
    assert sanitize_generated_title('Title: "Postgres MVCC Explained."') == "Postgres MVCC Explained"
    assert sanitize_generated_title("**Fixing React Hydration Errors!**\nExtra line") == "Fixing React Hydration Errors"
    assert sanitize_generated_title("   ") is None
    assert sanitize_generated_title(None) is None
    long_title = " ".join(["word"] * 30)
    sanitized = sanitize_generated_title(long_title)
    assert sanitized is not None and len(sanitized) <= 80


@pytest.mark.asyncio
async def test_generate_and_save_session_title_respects_expected_title():
    sid = uuid.uuid4()
    chat_obj = SimpleNamespace(id=sid, title="Initial placeholder")

    fake_db = AsyncMock()
    fake_db.get = AsyncMock(return_value=chat_obj)
    fake_db.commit = AsyncMock()

    cm = AsyncMock()
    cm.__aenter__.return_value = fake_db
    cm.__aexit__.return_value = False

    with (
        patch("app.services.session_titles.generate_with_gemini_fallback", AsyncMock(return_value="Debugging Postgres Locks")),
        patch("app.services.session_titles.AsyncSessionLocal", return_value=cm),
    ):
        saved = await generate_and_save_session_title(
            session_id=str(sid),
            user_id=str(uuid.uuid4()),
            user_prompt="Why is my Postgres query hanging?",
            assistant_reply="It is likely waiting on a row lock...",
            expected_title="Initial placeholder",
        )
        assert saved == "Debugging Postgres Locks"
        assert chat_obj.title == "Debugging Postgres Locks"
        fake_db.commit.assert_awaited_once()

        # If the user already renamed the session, do not overwrite it.
        chat_obj.title = "My Custom Title"
        fake_db.commit.reset_mock()
        saved_again = await generate_and_save_session_title(
            session_id=str(sid),
            user_id=str(uuid.uuid4()),
            user_prompt="Why is my Postgres query hanging?",
            assistant_reply="It is likely waiting on a row lock...",
            expected_title="Initial placeholder",
        )
        assert saved_again is None
        assert chat_obj.title == "My Custom Title"
        fake_db.commit.assert_not_awaited()


@pytest.mark.asyncio
async def test_discard_unanswered_prompt_deletes_empty_session():
    sid = uuid.uuid4()
    uid = uuid.uuid4()
    pid = uuid.uuid4()

    newest_msg = SimpleNamespace(id=pid, role="user", meta={}, parent_id=None)
    chat_obj = SimpleNamespace(id=sid, title="Hi")

    exec_result = MagicMock()
    exec_result.scalar_one_or_none.return_value = newest_msg

    fake_db = AsyncMock()
    fake_db.scalars.return_value = MagicMock(all=lambda: [])
    fake_db.execute = AsyncMock(return_value=exec_result)
    fake_db.delete = AsyncMock()
    fake_db.flush = AsyncMock()
    fake_db.commit = AsyncMock()
    fake_db.get = AsyncMock(return_value=chat_obj)
    # 1) before-sibling lookup -> None, 2) remaining msg -> None, 3) remaining doc -> None
    fake_db.scalar = AsyncMock(side_effect=[None, None, None])

    cm = AsyncMock()
    cm.__aenter__.return_value = fake_db
    cm.__aexit__.return_value = False

    persistence = ChatTurnPersistence(
        session_id=str(sid),
        user_id=str(uid),
        model_id="gemini-3.5-flash-lite",
        prompt_id=str(pid),
        edited_message_id=None,
        regenerate_message_id=None,
        session_deleted=lambda: False,
    )

    with patch("app.services.chat_turns.AsyncSessionLocal", return_value=cm):
        await persistence.discard_unanswered_prompt()

    deleted_objs = [call.args[0] for call in fake_db.delete.await_args_list]
    assert newest_msg in deleted_objs
    assert chat_obj in deleted_objs
    fake_db.commit.assert_awaited_once()


@pytest.mark.asyncio
async def test_discard_unanswered_prompt_keeps_non_empty_session():
    sid = uuid.uuid4()
    uid = uuid.uuid4()
    pid = uuid.uuid4()
    earlier_id = uuid.uuid4()

    newest_msg = SimpleNamespace(id=pid, role="user", meta={}, parent_id=earlier_id)
    chat_obj = SimpleNamespace(id=sid, title="Existing Chat")

    exec_result = MagicMock()
    exec_result.scalar_one_or_none.return_value = newest_msg

    fake_db = AsyncMock()
    fake_db.scalars.return_value = MagicMock(all=lambda: [])
    fake_db.execute = AsyncMock(return_value=exec_result)
    fake_db.delete = AsyncMock()
    fake_db.flush = AsyncMock()
    fake_db.commit = AsyncMock()
    fake_db.get = AsyncMock(return_value=chat_obj)
    # 1) before-sibling lookup -> None, 2) remaining msg -> earlier_id, 3) remaining doc -> None
    fake_db.scalar = AsyncMock(side_effect=[None, earlier_id, None])

    cm = AsyncMock()
    cm.__aenter__.return_value = fake_db
    cm.__aexit__.return_value = False

    persistence = ChatTurnPersistence(
        session_id=str(sid),
        user_id=str(uid),
        model_id="gemini-3.5-flash-lite",
        prompt_id=str(pid),
        edited_message_id=None,
        regenerate_message_id=None,
        session_deleted=lambda: False,
    )

    with patch("app.services.chat_turns.AsyncSessionLocal", return_value=cm):
        await persistence.discard_unanswered_prompt()

    deleted_objs = [call.args[0] for call in fake_db.delete.await_args_list]
    assert newest_msg in deleted_objs
    assert chat_obj not in deleted_objs
    fake_db.commit.assert_awaited_once()


@pytest.mark.asyncio
async def test_discard_trailing_guest_user_message_deletes_empty_doc():
    fake_collection = AsyncMock()
    fake_collection.update_one = AsyncMock(return_value=SimpleNamespace(modified_count=1))
    fake_collection.delete_one = AsyncMock()

    with patch("app.db.mongo.get_guest_db", return_value={"guest_sessions": fake_collection}):
        ok = await discard_trailing_guest_user_message("guest-1", "prompt-1")

    assert ok is True
    fake_collection.delete_one.assert_awaited_once_with({"_id": "guest-1", "messages": {"$size": 0}})


@pytest.mark.asyncio
async def test_save_account_prompt_does_not_branch_on_retry():
    chat_obj = SimpleNamespace(id=uuid.uuid4(), updated_at=None)
    edited_prompt = SimpleNamespace(id=uuid.uuid4())
    new_prompt = SimpleNamespace(id=uuid.uuid4())

    fake_db = AsyncMock()
    fake_db.add = MagicMock()
    fake_db.flush = AsyncMock()
    fake_db.scalar = AsyncMock(return_value=1)  # would look answered if checked
    fake_db.delete = AsyncMock()
    fake_db.commit = AsyncMock()

    with patch("app.services.chat_turns.select_version", AsyncMock()):
        restore_id = await save_account_prompt(
            fake_db, chat_obj, new_prompt, edited_prompt, preserve_branch=False
        )

    assert restore_id is None
    fake_db.delete.assert_awaited_once_with(edited_prompt)
    fake_db.scalar.assert_not_awaited()


@pytest.mark.asyncio
async def test_save_account_prompt_branches_on_user_edit():
    chat_obj = SimpleNamespace(id=uuid.uuid4(), updated_at=None)
    edited_prompt = SimpleNamespace(id=uuid.uuid4())
    new_prompt = SimpleNamespace(id=uuid.uuid4())

    fake_db = AsyncMock()
    fake_db.add = MagicMock()
    fake_db.flush = AsyncMock()
    fake_db.scalar = AsyncMock(return_value=1)
    fake_db.delete = AsyncMock()
    fake_db.commit = AsyncMock()

    with patch("app.services.chat_turns.select_version", AsyncMock()):
        restore_id = await save_account_prompt(
            fake_db, chat_obj, new_prompt, edited_prompt, preserve_branch=True
        )

    assert restore_id == str(edited_prompt.id)
    fake_db.delete.assert_not_awaited()


@pytest.mark.asyncio
async def test_mid_response_error_discards_turn_instead_of_saving():
    from app.orchestrator.agent import AgentOrchestrator
    from app.providers.base import BaseLLMProvider
    from app.providers.models import LLMChunk, LLMChunkType

    class HalfFailProvider(BaseLLMProvider):
        def __init__(self):
            super().__init__(model_id="gemini-3.5-flash-lite", model_name="gemini-3.5-flash-lite")

        async def stream_chat(self, messages, system_instruction, tools=None, temperature=0.2):
            yield LLMChunk(type=LLMChunkType.TOKEN, text="Half of an answer...")
            yield LLMChunk(type=LLMChunkType.ERROR, error="503 UNAVAILABLE")

    persist = AsyncMock(return_value=None)
    discard = AsyncMock(return_value=None)
    empty_memory = {"memory_enabled": False, "core_profile": "", "space_profile": "", "recent_digest": "", "references": []}
    empty_scope = {"space_name": None, "space_instruction": "", "space_files": [], "session_files": [],
                   "always_search_kb": True, "strict_kb_only": False}

    with (
        patch("app.orchestrator.agent.LLMProviderRegistry.get_provider", return_value=HalfFailProvider()),
        patch("app.orchestrator.agent.AgentOrchestrator._build_memory_context", AsyncMock(return_value=empty_memory)),
        patch("app.orchestrator.agent.AgentOrchestrator._fetch_space_and_session_context", AsyncMock(return_value=empty_scope)),
        patch("app.orchestrator.agent.AgentOrchestrator._load_context_summary", AsyncMock(return_value=("", None))),
        patch("app.services.chat_turns.ChatTurnPersistence.save_reply", persist),
        patch("app.services.chat_turns.ChatTurnPersistence.discard_unanswered_prompt", discard),
    ):
        orch = AgentOrchestrator(
            db=None,
            session_id="00000000-0000-0000-0000-000000000001",
            user_id="00000000-0000-0000-0000-000000000002",
            model_id="gemini-3.5-flash-lite",
        )
        events = [chunk async for chunk in orch.run_stream("hi", chat_history=[], user_message_already_persisted=True)]

    assert any('"type": "error"' in e for e in events)
    assert not any('"type": "done"' in e for e in events)
    persist.assert_not_awaited()
    discard.assert_awaited_once()


@pytest.mark.asyncio
async def test_reasoning_trace_is_persisted_in_reply_metadata():
    from app.orchestrator.agent import AgentOrchestrator
    from app.providers.base import BaseLLMProvider
    from app.providers.models import LLMChunk, LLMChunkType

    class ReasoningProvider(BaseLLMProvider):
        def __init__(self):
            super().__init__(model_id="gemini-3.5-flash-lite", model_name="gemini-3.5-flash-lite")

        async def stream_chat(self, messages, system_instruction, tools=None, temperature=0.2):
            yield LLMChunk(type=LLMChunkType.REASONING, text="Step 1: check inputs.\n")
            yield LLMChunk(type=LLMChunkType.REASONING, text="Step 2: compute result.")
            yield LLMChunk(type=LLMChunkType.TOKEN, text="The answer is 42.")
            yield LLMChunk(type=LLMChunkType.DONE)

    persist = AsyncMock(return_value="msg-1")
    empty_memory = {"memory_enabled": False, "core_profile": "", "space_profile": "", "recent_digest": "", "references": []}
    empty_scope = {"space_name": None, "space_instruction": "", "space_files": [], "session_files": [],
                   "always_search_kb": True, "strict_kb_only": False}

    with (
        patch("app.orchestrator.agent.LLMProviderRegistry.get_provider", return_value=ReasoningProvider()),
        patch("app.orchestrator.agent.AgentOrchestrator._build_memory_context", AsyncMock(return_value=empty_memory)),
        patch("app.orchestrator.agent.AgentOrchestrator._fetch_space_and_session_context", AsyncMock(return_value=empty_scope)),
        patch("app.orchestrator.agent.AgentOrchestrator._load_context_summary", AsyncMock(return_value=("", None))),
        patch("app.services.chat_turns.ChatTurnPersistence.save_reply", persist),
    ):
        orch = AgentOrchestrator(
            db=None,
            session_id="00000000-0000-0000-0000-000000000001",
            user_id="00000000-0000-0000-0000-000000000002",
            model_id="gemini-3.5-flash-lite",
        )
        events = [chunk async for chunk in orch.run_stream("what is 6*7", chat_history=[], user_message_already_persisted=True)]

    assert any('"type": "done"' in e for e in events)
    persist.assert_awaited_once()
    kwargs = persist.await_args.kwargs
    assert kwargs["reasoning"] == "Step 1: check inputs.\nStep 2: compute result."
    assert isinstance(kwargs["reasoning_duration_ms"], int)
    assert kwargs["reasoning_duration_ms"] >= 0
