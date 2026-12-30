"""
Pressing Stop cancels the stream. With text so far the reply is kept as a stopped
reply; with no text the user's message is undone, unless it was a regenerate.
"""

import asyncio
from unittest.mock import AsyncMock, patch

import pytest

from app.orchestrator.agent import AgentOrchestrator
from app.providers.base import BaseLLMProvider
from app.providers.models import LLMChunk, LLMChunkType

TURN = "app.services.chat_turns.ChatTurnPersistence"
EMPTY_MEMORY = {"memory_enabled": False, "core_profile": "", "space_profile": "", "recent_digest": "", "references": []}
EMPTY_SCOPE = {"space_name": None, "space_instruction": "", "space_files": [], "session_files": [],
               "always_search_kb": True, "strict_kb_only": False}


class SlowProvider(BaseLLMProvider):
    def __init__(self, tokens):
        super().__init__(model_id="gemini-3.5-flash-lite", model_name="gemini-3.5-flash-lite")
        self.tokens = tokens

    async def stream_chat(self, messages, system_instruction, tools=None, temperature=0.2):
        for t in self.tokens:
            yield LLMChunk(type=LLMChunkType.TOKEN, text=t)
        await asyncio.sleep(30)  # still "generating" when Stop arrives
        yield LLMChunk(type=LLMChunkType.DONE)


async def stop_after(tokens, *, undo_on_stop=True):
    persist = AsyncMock(return_value=None)
    discard = AsyncMock(return_value=None)
    patches = [
        patch("app.orchestrator.agent.LLMProviderRegistry.get_provider", return_value=SlowProvider(tokens)),
        patch("app.services.memory_context.MemoryContext.load", AsyncMock(side_effect=lambda prompt: dict(EMPTY_MEMORY, references=[]))),
        patch("app.orchestrator.turn_context.TurnContext.load_scope", AsyncMock(side_effect=lambda: dict(EMPTY_SCOPE))),
        patch("app.orchestrator.turn_context.TurnContext.load_summary", AsyncMock(return_value=("", None))),
        patch(f"{TURN}.save_reply", persist),
        patch(f"{TURN}.discard_unanswered_prompt", discard),
    ]
    for p in patches:
        p.start()
    try:
        orch = AgentOrchestrator(db=None, session_id="00000000-0000-0000-0000-000000000001",
                                 user_id="00000000-0000-0000-0000-000000000002", model_id="gemini-3.5-flash-lite")

        async def consume():
            async for _ in orch.run_stream("explain https", chat_history=[],
                                           user_message_already_persisted=True, undo_on_stop=undo_on_stop):
                pass

        task = asyncio.create_task(consume())
        await asyncio.sleep(0.3)
        task.cancel()  # what a client disconnect does to the stream
        with pytest.raises(asyncio.CancelledError):
            await task
    finally:
        for p in reversed(patches):
            p.stop()
    return persist, discard


@pytest.mark.asyncio
async def test_stop_with_text_keeps_a_stopped_reply():
    persist, discard = await stop_after(["HTTPS is ", "the secure"])
    persist.assert_awaited_once()
    kwargs = persist.await_args.kwargs
    assert kwargs["final_text"] == "HTTPS is the secure"
    assert kwargs["interrupted"] is True and kwargs["stop_reason"] == "stopped"
    discard.assert_not_awaited()


@pytest.mark.asyncio
async def test_stop_before_text_undoes_the_message():
    persist, discard = await stop_after([])
    discard.assert_awaited_once()
    persist.assert_not_awaited()


@pytest.mark.asyncio
async def test_stop_before_text_while_regenerating_keeps_the_message():
    persist, discard = await stop_after([], undo_on_stop=False)
    persist.assert_awaited_once()
    assert persist.await_args.kwargs["final_text"] == ""
    assert persist.await_args.kwargs["stop_reason"] == "stopped"
    discard.assert_not_awaited()


@pytest.mark.asyncio
async def test_stop_while_preparing_the_turn_undoes_the_message():
    """Stop before the model is called (memory/documents still loading)."""
    async def slow_memory(self, prompt):
        await asyncio.sleep(30)

    persist = AsyncMock(return_value=None)
    discard = AsyncMock(return_value=None)
    patches = [
        patch("app.orchestrator.agent.LLMProviderRegistry.get_provider", return_value=SlowProvider([])),
        patch("app.services.memory_context.MemoryContext.load", slow_memory),
        patch(f"{TURN}.save_reply", persist),
        patch(f"{TURN}.discard_unanswered_prompt", discard),
    ]
    for p in patches:
        p.start()
    try:
        orch = AgentOrchestrator(db=None, session_id="00000000-0000-0000-0000-000000000001",
                                 user_id="00000000-0000-0000-0000-000000000002", model_id="gemini-3.5-flash-lite")

        async def consume():
            async for _ in orch.run_stream("hi", chat_history=[], user_message_already_persisted=True):
                pass

        task = asyncio.create_task(consume())
        await asyncio.sleep(0.2)
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
    finally:
        for p in reversed(patches):
            p.stop()
    discard.assert_awaited_once()
    persist.assert_not_awaited()


@pytest.mark.asyncio
async def test_stop_as_stream_close_keeps_the_text_so_far():
    """If the disconnect lands while sending, the stream is closed instead of cancelled."""
    persist = AsyncMock(return_value=None)
    discard = AsyncMock(return_value=None)
    patches = [
        patch("app.orchestrator.agent.LLMProviderRegistry.get_provider", return_value=SlowProvider(["HTTPS ", "is"])),
        patch("app.services.memory_context.MemoryContext.load", AsyncMock(side_effect=lambda prompt: dict(EMPTY_MEMORY, references=[]))),
        patch("app.orchestrator.turn_context.TurnContext.load_scope", AsyncMock(side_effect=lambda: dict(EMPTY_SCOPE))),
        patch("app.orchestrator.turn_context.TurnContext.load_summary", AsyncMock(return_value=("", None))),
        patch(f"{TURN}.save_reply", persist),
        patch(f"{TURN}.discard_unanswered_prompt", discard),
    ]
    for p in patches:
        p.start()
    try:
        orch = AgentOrchestrator(db=None, session_id="00000000-0000-0000-0000-000000000001",
                                 user_id="00000000-0000-0000-0000-000000000002", model_id="gemini-3.5-flash-lite")
        stream = orch.run_stream("explain https", chat_history=[], user_message_already_persisted=True)
        tokens = 0
        async for raw in stream:
            if raw["type"] == "token":
                tokens += 1
                if tokens == 2:
                    break
        await stream.aclose()
    finally:
        for p in reversed(patches):
            p.stop()
    persist.assert_awaited_once()
    assert persist.await_args.kwargs["final_text"] == "HTTPS is"
    discard.assert_not_awaited()
