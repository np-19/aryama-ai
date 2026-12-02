"""The agent loop runs the tools the model asks for and sends the results back."""
import json
from unittest.mock import AsyncMock, patch

import pytest

from app.orchestrator.agent import AgentOrchestrator
from app.providers.base import BaseLLMProvider
from app.providers.models import LLMChunk, LLMChunkType, Role


class ToolThenAnswer(BaseLLMProvider):
    """First call asks for the calculator, the next call answers with text."""

    def __init__(self):
        super().__init__(model_id="gemini-3.5-flash-lite", model_name="gemini-3.5-flash-lite")
        self.calls = []

    async def stream_chat(self, messages, system_instruction, tools=None, temperature=0.2):
        self.calls.append([(m.role, m.content) for m in messages])
        if len(self.calls) == 1:
            yield LLMChunk(type=LLMChunkType.TOOL_CALL, tool_call={"name": "calculator", "args": {"expression": "6 * 7"}, "id": "c1"})
        else:
            yield LLMChunk(type=LLMChunkType.TOKEN, text="It is 42.")
        yield LLMChunk(type=LLMChunkType.DONE)


@pytest.mark.asyncio
async def test_tool_call_runs_and_result_goes_back_to_the_model():
    provider = ToolThenAnswer()
    with patch("app.orchestrator.agent.LLMProviderRegistry.get_provider", return_value=provider), \
         patch("app.db.mongo.append_guest_turn", AsyncMock(return_value=None)):
        orch = AgentOrchestrator(db=None, session_id="agent-loop-test", user_id=None, model_id="gemini-3.5-flash-lite")
        events = [json.loads(raw[6:]) async for raw in orch.run_stream("what is 6 times 7?") if raw.startswith("data: ")]

    types = [e["type"] for e in events]
    assert "tool_start" in types and "tool_end" in types
    tool_end = next(e for e in events if e["type"] == "tool_end")
    assert tool_end["tool"] == "calculator" and not tool_end.get("error")
    assert len(provider.calls) == 2
    second = provider.calls[1]
    assert second[-1][0] == Role.TOOL and "42" in second[-1][1]
    assert types[-1] == "done"
    assert "".join(e["text"] for e in events if e["type"] == "token") == "It is 42."


class BlockAsTool(BaseLLMProvider):
    """Calls a block type as if it were a tool, then answers."""

    def __init__(self):
        super().__init__(model_id="gemini-3.5-flash-lite", model_name="gemini-3.5-flash-lite")
        self.calls = []

    async def stream_chat(self, messages, system_instruction, tools=None, temperature=0.2):
        self.calls.append([(m.role, m.content) for m in messages])
        if len(self.calls) == 1:
            yield LLMChunk(type=LLMChunkType.TOOL_CALL, tool_call={"name": "Choices", "args": {"question": "q"}, "id": "c1"})
        else:
            yield LLMChunk(type=LLMChunkType.TOKEN, text="ok")
        yield LLMChunk(type=LLMChunkType.DONE)


@pytest.mark.asyncio
async def test_block_called_as_tool_gets_pointed_back_at_the_fence():
    provider = BlockAsTool()
    with patch("app.orchestrator.agent.LLMProviderRegistry.get_provider", return_value=provider), \
         patch("app.db.mongo.append_guest_turn", AsyncMock(return_value=None)):
        orch = AgentOrchestrator(db=None, session_id="agent-loop-test", user_id=None, model_id="gemini-3.5-flash-lite")
        events = [json.loads(raw[6:]) async for raw in orch.run_stream("pick one") if raw.startswith("data: ")]

    types = [e["type"] for e in events]
    assert "tool_start" not in types and "tool_end" not in types
    observation = provider.calls[1][-1][1]
    assert "not a tool" in observation and "```choices" in observation


class Looping(BaseLLMProvider):
    """Repeats one phrase forever, like a model stuck in a loop."""

    def __init__(self, finish_reason=None, endless=True):
        super().__init__(model_id="gemini-3.5-flash-lite", model_name="gemini-3.5-flash-lite")
        self.sent = 0
        self.closed = False
        self.finish_reason = finish_reason
        self.endless = endless

    async def stream_chat(self, messages, system_instruction, tools=None, temperature=0.2):
        try:
            yield LLMChunk(type=LLMChunkType.TOKEN, text="Here are some words: ")
            while self.endless or self.sent < 3:
                self.sent += 1
                yield LLMChunk(type=LLMChunkType.TOKEN, text="fractal hypergraph kinetic heuristic convergence stochastic ")
                if self.sent > 5000:
                    break  # the guard failed; keep the test from hanging
            yield LLMChunk(type=LLMChunkType.DONE, finish_reason=self.finish_reason)
        finally:
            self.closed = True


async def _run(provider, saved):
    with patch("app.orchestrator.agent.LLMProviderRegistry.get_provider", return_value=provider), \
         patch("app.db.mongo.append_guest_turn", AsyncMock(side_effect=lambda **kw: saved.append(kw))):
        orch = AgentOrchestrator(db=None, session_id="agent-loop-test", user_id=None, model_id="gemini-3.5-flash-lite")
        return [json.loads(raw[6:]) async for raw in orch.run_stream("generate 1000 tokens") if raw.startswith("data: ")]


@pytest.mark.asyncio
async def test_looping_reply_is_stopped_and_trimmed():
    provider = Looping()
    saved = []
    events = await _run(provider, saved)

    assert provider.sent < 200 and provider.closed
    replaced = next(e for e in events if e["type"] == "replace_text")["text"]
    assert replaced.startswith("Here are some words: ")
    assert replaced.count("hypergraph") <= 2
    done = events[-1]
    assert done["type"] == "done" and done["stop_reason"] == "repetition"
    model_msg = saved[0]["model_message"]
    assert model_msg["content"] == replaced
    assert model_msg["metadata"]["stop_reason"] == "repetition"


@pytest.mark.asyncio
async def test_reply_at_output_cap_is_marked_cut_off():
    saved = []
    events = await _run(Looping(finish_reason="length", endless=False), saved)
    assert events[-1]["stop_reason"] == "length"
    assert saved[0]["model_message"]["metadata"]["stop_reason"] == "length"
