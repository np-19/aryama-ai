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
