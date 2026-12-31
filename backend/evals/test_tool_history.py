"""Earlier tool calls reach the model as short stubs, and their full output can be fetched by id."""
import json
from unittest.mock import AsyncMock, patch

import pytest

from app.orchestrator.agent import AgentOrchestrator
from app.providers.base import BaseLLMProvider
from app.providers.models import LLMChunk, LLMChunkType, Role
from app.tools.tool_history import annotate_history, get_tool_result

SEARCH = {
    "name": "search_web", "tool": "search_web", "args": {"query": "rtx 5090 price"}, "status": "success",
    "result": [{"title": "RTX 5090 review", "link": "a", "snippet": "costs $1,999 " * 800},
               {"title": "GPU prices drop", "link": "b", "snippet": "x"}],
}
CODE = {
    "name": "execute_python_code", "args": {"code": "print(sum(range(10)))\n" * 50}, "status": "success",
    "result": {"stdout": "45\n", "exit_code": 0, "images": ["/media/plots/p.png"]},
}

HISTORY = [
    {"role": "user", "content": "hi"},
    {"role": "model", "content": "Hello!", "meta": {}},
    {"role": "user", "content": "gpu price?"},
    {"role": "model", "content": "About $2k.", "meta": {"tools": [
        {"name": "compact_context", "args": {}, "result": {}}, SEARCH, CODE]}},
]


def test_stubs_are_short_one_line_per_call_and_leave_input_alone():
    out, index = annotate_history(HISTORY)
    assert set(index) == {"t2.1", "t2.2"}  # compact_context is skipped; reply 1 has no tools
    assert out[1]["content"] == "Hello!"
    reply = out[3]["content"]
    assert reply.startswith("<tool_history>\n[t2.1 search_web(query=\"rtx 5090 price\") → 2 results: RTX 5090 review; GPU prices drop]")
    assert "[t2.2 execute_python_code(code=\"…\") → 1 image(s)]" in reply
    assert "45" not in reply
    assert reply.endswith("</tool_history>\nAbout $2k.")
    assert len(reply) < 400
    assert HISTORY[3]["content"] == "About $2k."  # not mutated


def test_ids_stay_the_same_when_older_messages_are_gone():
    longer = HISTORY + [{"role": "user", "content": "more"},
                        {"role": "model", "content": "ok", "meta": {"tools": [CODE]}}]
    _, index = annotate_history(longer)
    assert index["t2.1"] is SEARCH and index["t3.1"] is CODE


@pytest.mark.asyncio
async def test_get_tool_result_returns_full_output_or_lists_ids():
    _, index = annotate_history(HISTORY)
    full = await get_tool_result(id="t2.1", tool_index=index)
    assert full["tool"] == "search_web" and "costs $1,999" in full["result"]
    assert len(full["result"]) <= 8001 and full["truncated"]
    missing = await get_tool_result(id="t9.9", tool_index=index)
    assert "error" in missing and missing["available_ids"] == ["t2.1", "t2.2"]


class FetchThenAnswer(BaseLLMProvider):
    def __init__(self):
        super().__init__(model_id="gemini-3.5-flash-lite", model_name="gemini-3.5-flash-lite")
        self.calls, self.tools, self.systems = [], [], []

    async def stream_chat(self, messages, system_instruction, tools=None, temperature=0.2):
        self.calls.append([(m.role, m.content) for m in messages])
        self.tools.append({t.name for t in (tools or [])})
        self.systems.append(system_instruction)
        if len(self.calls) == 1:
            yield LLMChunk(type=LLMChunkType.TOOL_CALL, tool_call={"name": "get_tool_result", "args": {"id": "t2.1"}, "id": "c1"})
        else:
            yield LLMChunk(type=LLMChunkType.TOKEN, text="It costs $1,999.")
        yield LLMChunk(type=LLMChunkType.DONE)


async def _run(history, prompt):
    provider = FetchThenAnswer()
    with patch("app.orchestrator.agent.LLMProviderRegistry.get_provider", return_value=provider), \
         patch("app.db.guest_sessions.append_guest_turn", AsyncMock(return_value=None)):
        orch = AgentOrchestrator(db=None, session_id="tool-history-test", user_id=None, model_id="gemini-3.5-flash-lite")
        events = [raw async for raw in orch.run_stream(prompt, chat_history=history)]
    return provider, events


@pytest.mark.asyncio
async def test_model_sees_stubs_and_can_fetch_a_result():
    provider, events = await _run(HISTORY, "what did the review say?")
    first = provider.calls[0]
    assert any(role == Role.ASSISTANT and "[t2.2 execute_python_code" in text for role, text in first)
    assert "get_tool_result" in provider.tools[0]
    assert "TOOL HISTORY" in provider.systems[0]
    tool_msg = provider.calls[1][-1]
    assert tool_msg[0] == Role.TOOL and "costs $1,999" in tool_msg[1]
    assert events[-1]["type"] == "done"

    _, index = annotate_history(HISTORY)
    py_res = await get_tool_result(id="t2.2", tool_index=index)
    assert py_res["args"] == {"code": "…"}
    assert "45" not in py_res["result"]
    assert "/media/plots/p.png" in py_res["result"]


@pytest.mark.asyncio
async def test_no_tool_history_means_no_fetch_tool_and_no_note():
    provider, _ = await _run(HISTORY[:2], "hello again")
    assert "get_tool_result" not in provider.tools[0]
    assert "TOOL HISTORY" not in provider.systems[0]
