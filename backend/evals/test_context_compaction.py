"""
Context compaction: nothing changes below the history budget (so the prompt stays
cacheable), the older part is summarized once the budget is reached, and the
summary is reused until the next compaction.
"""

from datetime import datetime, timedelta, timezone
from unittest.mock import AsyncMock, patch

import json
import pytest

from app.orchestrator.agent import AgentOrchestrator
from app.orchestrator.prompts import build_system_instruction
from app.orchestrator.context_compactor import (
    SUMMARY_SYSTEM,
    render_transcript,
    split_for_compaction,
    summary_block,
)
from app.providers.base import BaseLLMProvider
from app.providers.models import LLMChunk, LLMChunkType

TURN = "app.services.chat_turns.ChatTurnPersistence"
EMPTY_MEMORY = {"memory_enabled": True, "core_profile": "", "space_profile": "", "recent_digest": "", "references": []}
EMPTY_SCOPE = {"space_name": None, "space_instruction": "", "space_files": [], "session_files": [],
               "always_search_kb": True, "strict_kb_only": False}
T0 = datetime(2026, 12, 1, tzinfo=timezone.utc)


def turn(i, size=40):
    return [
        {"role": "user", "content": f"q{i} " + "u" * size, "created_at": T0 + timedelta(minutes=2 * i)},
        {"role": "model", "content": f"a{i} " + "m" * size, "created_at": T0 + timedelta(minutes=2 * i + 1)},
    ]


# --- pure helpers ---


def test_split_keeps_whole_recent_turns():
    history = turn(0, 400) + turn(1, 400) + turn(2, 40)
    older, recent = split_for_compaction(history, keep_recent_tokens=60)
    assert recent == history[4:]
    assert older == history[:4]


def test_split_keeps_the_last_turn_even_when_it_is_big():
    history = turn(0, 40) + turn(1, 4000)
    older, recent = split_for_compaction(history, keep_recent_tokens=10)
    assert recent == history[2:]
    assert older == history[:2]


def test_transcript_merges_previous_summary_and_keeps_messages_verbatim():
    older = [
        {"role": "user", "content": "chart it"},
        {"role": "model", "content": "Q1 revenue was 1."},
    ]
    text = render_transcript("- earlier goal", older)
    assert "<PreviousSummary>\n- earlier goal" in text
    assert "USER: chart it" in text
    assert "ASSISTANT: Q1 revenue was 1." in text
    assert summary_block("") == ""
    assert "<EarlierInThisChat>" in summary_block("x")


# --- run_stream ---


class FakeProvider(BaseLLMProvider):
    """Answers the summary call with SUMMARY and the chat call with ok; records both."""

    def __init__(self):
        super().__init__(model_id="gemini-3.5-flash-lite", model_name="gemini-3.5-flash-lite")
        self.calls = []

    async def stream_chat(self, messages, system_instruction, tools=None, temperature=0.2):
        is_summary = system_instruction == SUMMARY_SYSTEM
        self.calls.append({"summary": is_summary, "system": system_instruction, "messages": [m.content for m in messages]})
        yield LLMChunk(type=LLMChunkType.TOKEN, text="- user wants a migration plan" if is_summary else "ok")
        yield LLMChunk(type=LLMChunkType.DONE)


async def run(history, *, summary=("", None), window_share=None):
    provider = FakeProvider()
    saved = {}

    async def save(self, text, until):
        saved["summary"], saved["until"] = text, until
        return True

    patches = [
        patch("app.orchestrator.agent.LLMProviderRegistry.get_provider", return_value=provider),
        patch("app.services.memory_context.MemoryContext.load", AsyncMock(side_effect=lambda prompt: dict(EMPTY_MEMORY, references=[]))),
        patch("app.orchestrator.turn_context.TurnContext.load_scope", AsyncMock(side_effect=lambda: dict(EMPTY_SCOPE))),
        patch(f"{TURN}.save_reply", AsyncMock(return_value="saved-id")),
        patch("app.orchestrator.turn_context.TurnContext.load_summary", AsyncMock(return_value=summary)),
        patch("app.orchestrator.turn_context.TurnContext.save_summary", save),
        patch("app.orchestrator.tool_executor.AuditLogger.log_call", AsyncMock(return_value=None)),
    ]
    if window_share is not None:
        patches.append(patch("app.orchestrator.agent.HISTORY_SHARE", window_share))
    for p in patches:
        p.start()
    try:
        orch = AgentOrchestrator(db=None, session_id="00000000-0000-0000-0000-000000000001",
                                 user_id="00000000-0000-0000-0000-000000000002", model_id="gemini-3.5-flash-lite")
        events = [chunk async for chunk in orch.run_stream("next", chat_history=history)]
    finally:
        for p in reversed(patches):
            p.stop()
    return provider, saved, json.dumps(events)


@pytest.mark.asyncio
async def test_no_compaction_below_the_limit():
    history = turn(0) + turn(1)
    provider, saved, events = await run(history)
    assert [c["summary"] for c in provider.calls] == [False]
    assert saved == {}
    assert "compact_context" not in events
    sent = provider.calls[0]["messages"]
    assert sent[:4] == [m["content"] for m in history]
    assert "<EarlierInThisChat>" not in provider.calls[0]["system"]


@pytest.mark.asyncio
async def test_compacts_at_the_limit_and_keeps_recent_turns():
    # Flash Lite's window is 1M tokens. Size the test against the system prompt
    # the turn actually receives.
    history = turn(0, 4000) + turn(1, 4000) + turn(2, 40)
    system = build_system_instruction("normal", mem_ctx=EMPTY_MEMORY)
    share = (len(system) // 4 + 2000) / 1_048_576
    provider, saved, events = await run(history, window_share=share)

    assert [c["summary"] for c in provider.calls] == [True, False]
    assert "q0" in provider.calls[0]["messages"][0]
    assert saved["summary"] == "- user wants a migration plan"
    assert saved["until"] == history[3]["created_at"]  # last compacted message

    chat = provider.calls[1]
    assert "<EarlierInThisChat>" in chat["system"] and "migration plan" in chat["system"]
    assert chat["messages"][:2] == [history[4]["content"], history[5]["content"]]
    assert chat["messages"][-1].endswith("next")
    assert '"tool": "compact_context"' in events


@pytest.mark.asyncio
async def test_existing_summary_is_reused_without_a_new_call():
    history = turn(0) + turn(1) + turn(2)
    provider, saved, _ = await run(history, summary=("- earlier stuff", history[3]["created_at"]))
    assert [c["summary"] for c in provider.calls] == [False]
    assert saved == {}
    chat = provider.calls[0]
    assert "- earlier stuff" in chat["system"]
    # Only messages after the summary are sent verbatim.
    assert chat["messages"][:2] == [history[4]["content"], history[5]["content"]]


@pytest.mark.asyncio
async def test_failed_summary_falls_back_to_dropping_oldest():
    class FailingSummary(FakeProvider):
        async def stream_chat(self, messages, system_instruction, tools=None, temperature=0.2):
            if system_instruction == SUMMARY_SYSTEM:
                yield LLMChunk(type=LLMChunkType.ERROR, error="quota")
                return
            async for c in super().stream_chat(messages, system_instruction, tools, temperature):
                yield c

    history = turn(0, 4000) + turn(1, 4000) + turn(2, 40)
    provider = FailingSummary()
    with patch(f"{__name__}.FakeProvider", lambda: provider):
        _, saved, events = await run(history, window_share=0.004)
    assert saved == {}
    assert "Could not summarize" in events
    chat = [c for c in provider.calls if not c["summary"]][0]
    assert "<History>" in chat["system"]  # oldest messages dropped instead
    assert chat["messages"][-1].endswith("next")
