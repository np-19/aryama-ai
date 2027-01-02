"""The agent loop runs the tools the model asks for and sends the results back."""
import asyncio
import json
from unittest.mock import AsyncMock, patch

import pytest

from app.orchestrator.agent import AgentOrchestrator
from app.orchestrator.prompts import build_system_instruction
from app.services.chat_turns import ChatTurnPersistence
from app.providers.base import BaseLLMProvider
from app.providers.models import LLMChunk, LLMChunkType, Role
from app.providers.openai_provider import OpenAICompatibleProvider
from evals.test_providers import _make_mock_stream_client
from evals.test_stop_generation import EMPTY_MEMORY, EMPTY_SCOPE


class ToolThenAnswer(BaseLLMProvider):
    """First call asks for the calculator, the next call answers with text."""

    def __init__(self):
        super().__init__(model_id="gemini-3.5-flash-lite", model_name="gemini-3.5-flash-lite")
        self.calls = []

    async def stream_chat(self, messages, system_instruction, tools=None, temperature=0.2):
        self.calls.append(list(messages))
        if len(self.calls) == 1:
            yield LLMChunk(type=LLMChunkType.TOOL_CALL, tool_call={"name": "calculator", "args": {"expression": "6 * 7"}, "id": "c1"})
        else:
            yield LLMChunk(type=LLMChunkType.TOKEN, text="It is 42.")
        yield LLMChunk(type=LLMChunkType.DONE)


@pytest.mark.asyncio
async def test_tool_call_runs_and_result_goes_back_to_the_model():
    provider = ToolThenAnswer()
    with patch("app.orchestrator.agent.LLMProviderRegistry.get_provider", return_value=provider), \
         patch("app.db.guest_sessions.append_guest_turn", AsyncMock(return_value=None)):
        orch = AgentOrchestrator(db=None, session_id="agent-loop-test", user_id=None, model_id="gemini-3.5-flash-lite")
        events = [raw async for raw in orch.run_stream("what is 6 times 7?")]

    types = [e["type"] for e in events]
    assert "tool_start" in types and "tool_end" in types
    tool_end = next(e for e in events if e["type"] == "tool_end")
    assert tool_end["tool"] == "calculator" and not tool_end.get("error")
    assert len(provider.calls) == 2
    second = provider.calls[1]
    assert second[-2].role == Role.ASSISTANT
    assert second[-2].tool_calls[0]["id"] == second[-1].tool_call_id == "c1"
    assert second[-1].role == Role.TOOL and "42" in second[-1].content
    assert types[-1] == "done"
    assert "".join(e["text"] for e in events if e["type"] == "token") == "It is 42."


@pytest.mark.asyncio
async def test_text_before_tool_call_is_kept_in_stream_stop_buffer_and_saved_reply():
    class TextToolAnswer(ToolThenAnswer):
        async def stream_chat(self, messages, system_instruction, tools=None, temperature=0.2):
            self.calls.append(list(messages))
            if len(self.calls) == 1:
                yield LLMChunk(type=LLMChunkType.TOKEN, text="First, I will calculate. ")
                yield LLMChunk(type=LLMChunkType.TOOL_CALL, tool_call={
                    "name": "calculator", "args": {"expression": "6 * 7"}, "id": "c1"
                })
            else:
                yield LLMChunk(type=LLMChunkType.TOKEN, text="The result is 42.")
            yield LLMChunk(type=LLMChunkType.DONE)

    provider = TextToolAnswer()
    saved = []

    async def save_turn(**kwargs):
        saved.append(kwargs)

    with patch("app.orchestrator.agent.LLMProviderRegistry.get_provider", return_value=provider), \
         patch("app.db.guest_sessions.append_guest_turn", AsyncMock(side_effect=save_turn)):
        orch = AgentOrchestrator(db=None, session_id="agent-loop-test", user_id=None, model_id="gemini-3.5-flash-lite")
        events = [raw async for raw in orch.run_stream("what is 6 times 7?")]

    expected = "First, I will calculate. The result is 42."
    assert "".join(e["text"] for e in events if e["type"] == "token") == expected
    assert saved[0]["model_message"]["content"] == expected
    assert "".join(orch.turn.text) == expected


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
         patch("app.db.guest_sessions.append_guest_turn", AsyncMock(side_effect=lambda **kw: saved.append(kw))):
        orch = AgentOrchestrator(db=None, session_id="agent-loop-test", user_id=None, model_id="gemini-3.5-flash-lite")
        return [raw async for raw in orch.run_stream("generate 1000 tokens")]


@pytest.mark.asyncio
@pytest.mark.parametrize("invalid_name", ["search_web" * 21, "unknown_tool", "search_web"])
async def test_invalid_tool_calls_are_kept_out_of_history_and_stop_after_one_recovery(invalid_name):
    class InvalidToolCaller(ToolThenAnswer):
        async def stream_chat(self, messages, system_instruction, tools=None, temperature=0.2):
            self.calls.append(list(messages))
            assert len(self.calls) <= 2
            yield LLMChunk(type=LLMChunkType.TOOL_CALL, tool_call={
                "id": "invalid", "name": invalid_name, "args": {"query": "cricket score"},
            })
            yield LLMChunk(type=LLMChunkType.DONE)

    provider = InvalidToolCaller()
    events = await _run(provider, [])
    assert len(provider.calls) == 2
    assert all(not message.tool_calls and message.role != Role.TOOL for message in provider.calls[1])
    assert provider.calls[1][-1].role == Role.USER
    assert "tool" in provider.calls[1][-1].content
    assert not any(event["type"] == "tool_start" for event in events)
    assert events[-1]["type"] == "error"
    assert "invalid or unavailable tool" in events[-1]["message"]


@pytest.mark.asyncio
@pytest.mark.parametrize("ignores_tool_budget", [False, True])
async def test_tool_budget_allows_one_final_answer_without_tools(ignores_tool_budget):
    class PersistentToolCaller(ToolThenAnswer):
        async def stream_chat(self, messages, system_instruction, tools=None, temperature=0.2):
            has_calculator = any(tool.name == "calculator" for tool in (tools or []))
            self.calls.append(has_calculator)
            assert len(self.calls) <= 2, "The turn sent another model request after the tool budget"
            if has_calculator or ignores_tool_budget:
                yield LLMChunk(
                    type=LLMChunkType.TOOL_CALL,
                    tool_call={"name": "calculator", "args": {"expression": "6 * 7"}, "id": "c1"},
                )
            else:
                yield LLMChunk(type=LLMChunkType.TOKEN, text="It is 42.")
            yield LLMChunk(type=LLMChunkType.DONE)

    provider = PersistentToolCaller()
    saved = []
    with patch("app.orchestrator.agent.settings.MAX_TOOL_ROUNDS_PER_TURN", 1):
        events = await _run(provider, saved)

    assert provider.calls == [True, False]
    assert sum(event["type"] == "tool_start" for event in events) == 1
    assert not any(event.get("code") == "tool_limit" for event in events)
    assert events[-1]["type"] == "done"
    assert saved[0]["model_message"]["content"]
    if not ignores_tool_budget:
        assert saved[0]["model_message"]["content"] == "It is 42."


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


async def _run_signed_in_web(provider, dispatch, persist, audit, *, prompt="What's the match result?",
                             history=None, space_id=None, regenerate_message_id=None, attachments=None):
    with patch("app.orchestrator.agent.LLMProviderRegistry.get_provider", return_value=provider), \
         patch("app.services.memory_context.MemoryContext.load", AsyncMock(return_value=dict(EMPTY_MEMORY))), \
         patch("app.orchestrator.turn_context.TurnContext.load_scope", AsyncMock(return_value=dict(EMPTY_SCOPE))), \
         patch("app.orchestrator.turn_context.TurnContext.load_summary", AsyncMock(return_value=("", None))), \
         patch.object(ChatTurnPersistence, "save_reply", persist), \
         patch("app.orchestrator.tool_executor.AsyncSessionLocal"), \
         patch("app.orchestrator.tool_executor.AuditLogger.log_call", audit), \
         patch("app.orchestrator.tool_executor.TimeoutSentinel.execute_with_timeout", dispatch):
        orch = AgentOrchestrator(
            db=None, session_id="web-test", user_id="signed-in-user", space_id=space_id,
            regenerate_message_id=regenerate_message_id,
        )
        return [raw async for raw in orch.run_stream(
            prompt, chat_history=history, image_attachment_metas=attachments,
        )]


@pytest.mark.asyncio
@pytest.mark.parametrize("tail,expected", [
    (["</tool_", "history>", "Here is the score: 118."], "Here is the score: 118."),
    (["</tool_history>2 <", " 3. <tool_history>another call</tool_history> Done."], "2 < 3.  Done."),
    ([], ""),
])
async def test_echoed_tool_history_is_excluded_from_stream_and_saved_reply(tail, expected):
    class EchoingHistory(ToolThenAnswer):
        async def stream_chat(self, messages, system_instruction, tools=None, temperature=0.2):
            for text in ["<tool_", "history>[t4.1 search_web() → 5 results]", *tail]:
                yield LLMChunk(type=LLMChunkType.TOKEN, text=text)
            yield LLMChunk(type=LLMChunkType.DONE)

    persist = AsyncMock(return_value="reply-id")
    events = await _run_signed_in_web(EchoingHistory(), AsyncMock(), persist, AsyncMock())
    assert "".join(event["text"] for event in events if event["type"] == "token") == expected
    assert persist.await_args.kwargs["final_text"] == expected


@pytest.mark.asyncio
async def test_simple_web_lookup_searches_once_then_uses_one_small_model_call():
    class AnswerFromEvidence(ToolThenAnswer):
        async def stream_chat(self, messages, system_instruction, tools=None, temperature=0.2):
            self.calls.append((list(messages), system_instruction, tools))
            yield LLMChunk(type=LLMChunkType.TOKEN, text="See the match report.")
            yield LLMChunk(type=LLMChunkType.DONE)

    provider = AnswerFromEvidence()
    hits = [
        {"title": f"Cricket results {i}", "url": f"https://example.com/score/{i}", "snippet": "x" * 4000,
         "engine": "test-search"}
        for i in range(4)
    ]
    dispatch = AsyncMock(return_value=hits)
    persist = AsyncMock(return_value="reply-id")
    events = await _run_signed_in_web(
        provider, dispatch, persist, AsyncMock(), prompt="cricket score",
        history=[{"role": "user", "content": "unrelated earlier messages " * 5000}],
    )

    dispatch.assert_awaited_once()
    assert dispatch.await_args.kwargs["query"] == "cricket score live today"
    assert dispatch.await_args.kwargs["num_results"] == 3
    (messages, prompt, tools), = provider.calls
    assert tools is None
    assert len(prompt) < 700
    assert len(messages) == 1
    assert len(messages[0].content) < 2000
    assert "/score/0" in messages[0].content and "/score/3" not in messages[0].content
    assert [event["tool"] for event in events if event["type"] == "tool_start"] == ["search_web"]
    assert persist.await_args.kwargs["turn_executed_tools"][0]["result"] == hits
    assert events[-1]["usage"]["llm_calls"] == 1


@pytest.mark.asyncio
@pytest.mark.parametrize("results", [[], [{"error": "Search unavailable."}], asyncio.TimeoutError()])
async def test_simple_web_lookup_with_no_evidence_uses_zero_model_calls(results):
    provider = ToolThenAnswer()
    dispatch = AsyncMock(side_effect=[results])
    persist = AsyncMock(return_value="reply-id")
    events = await _run_signed_in_web(provider, dispatch, persist, AsyncMock(), prompt="weather in Delhi")

    dispatch.assert_awaited_once()
    assert provider.calls == []
    assert any(event["type"] == "token" for event in events)
    assert events[-1]["type"] == "done"
    assert events[-1]["usage"]["llm_calls"] == events[-1]["usage"]["total_tokens"] == 0
    assert events[-1]["usage"]["context_tokens"] is None


@pytest.mark.asyncio
@pytest.mark.parametrize("scope", [
    {"space_id": "private-space"},
    {"attachments": [{"filename": "scorecard.pdf"}]},
])
async def test_context_dependent_search_keeps_the_regular_agent_path(scope):
    provider = ToolThenAnswer()
    dispatch = AsyncMock(return_value={"result": 42})
    await _run_signed_in_web(
        provider, dispatch, AsyncMock(return_value="reply-id"), AsyncMock(),
        prompt="cricket score", **scope,
    )
    dispatch.assert_awaited_once()
    assert len(provider.calls) == 2
    assert dispatch.await_args.kwargs["expression"] == "6 * 7"


@pytest.mark.asyncio
async def test_simple_lookup_does_not_follow_unrequested_model_tool_calls():
    provider = ToolThenAnswer()
    dispatch = AsyncMock(return_value=[{"title": "Score", "url": "https://example.com/score"}])
    events = await _run_signed_in_web(provider, dispatch, AsyncMock(), AsyncMock(), prompt="cricket score")

    assert len(provider.calls) == dispatch.await_count == 1
    assert events[-1]["type"] == "error"


@pytest.mark.asyncio
async def test_failed_simple_lookup_regeneration_keeps_existing_reply():
    provider = ToolThenAnswer()
    dispatch = AsyncMock(return_value=[{"error": "Search unavailable."}])
    persist = AsyncMock()
    events = await _run_signed_in_web(
        provider, dispatch, persist, AsyncMock(), prompt="cricket score", regenerate_message_id="existing",
    )

    assert events[-1]["type"] == "error"
    assert provider.calls == []
    persist.assert_not_awaited()


@pytest.mark.asyncio
async def test_repeated_haiku_tool_name_executes_one_search_and_replays_a_valid_pair():
    # The live AICredits probe repeated the full function name in all 13 deltas.
    args = '{"query":"cricket score"}'
    first_stream = [
        "data: " + json.dumps({"choices": [{"delta": {"tool_calls": [{
            "index": 0,
            "id": "search-live-pattern",
            "function": {"name": "search_web", "arguments": args[2*i:2*i+2]},
        }]}}]})
        for i in range(13)
    ] + ["data: [DONE]"]
    second_stream = [
        'data: {"choices":[{"delta":{"content":"Here is the match result."}}]}',
        "data: [DONE]",
    ]
    sent = []

    async def frames():
        for line in first_stream if len(sent) == 1 else second_stream:
            yield line

    provider = OpenAICompatibleProvider("aicredits-anthropic-claude-haiku-5.5", "haiku-test")
    dispatch = AsyncMock(return_value=[{"title": "Cricket results", "url": "https://example.com/score"}])
    persist = AsyncMock(return_value="reply-id")
    with patch("app.providers.openai_provider.httpx.AsyncClient", _make_mock_stream_client(frames, sent)):
        events = await _run_signed_in_web(provider, dispatch, persist, AsyncMock())

    dispatch.assert_awaited_once()
    assert dispatch.await_args.kwargs["query"] == "cricket score"
    assert len(sent) == 2
    assistant, result = sent[1]["messages"][-2:]
    call, = assistant["tool_calls"]
    assert call["function"]["name"] == result["name"] == "search_web"
    assert call["id"] == result["tool_call_id"] == "search-live-pattern"
    assert events[-1]["type"] == "done" and events[-1]["usage"]["llm_calls"] == 2


@pytest.mark.asyncio
@pytest.mark.parametrize("search_outcome", ["success", "unavailable", "timeout"])
async def test_web_requests_reuse_prior_results_and_stop_after_a_search_outage(search_outcome):
    from app.tools.web_search import SEARCH_UNAVAILABLE

    url = "https://example.com/article"
    search_result = [{"title": "Match report", "url": url, "snippet": "x" * 4000}]
    if search_outcome == "unavailable":
        search_result = [{"error": "Search service is down.", "code": SEARCH_UNAVAILABLE}]
    elif search_outcome == "timeout":
        search_result = TimeoutError()
    page_result = {"url": url, "content": "Article text"}

    class WebThenAnswer(ToolThenAnswer):
        tool_names = []

        async def stream_chat(self, messages, system_instruction, tools=None, temperature=0.2):
            self.calls.append(list(messages))
            self.tool_names.append({tool.name for tool in tools or []})
            second_query = "match result" if search_outcome == "success" else "different match result"
            requests = [
                [("search_web", {"query": "match result"}), ("search_web", {"query": second_query, "num_results": 5})],
                [("fetch_web_page", {"url": url})],
                [("fetch_web_page", {"url": url})],
                [],
            ][len(self.calls) - 1]
            for index, (name, args) in enumerate(requests):
                yield LLMChunk(type=LLMChunkType.TOOL_CALL, tool_call={
                    "id": f"call-{len(self.calls)}-{index}", "name": name, "args": args,
                })
            if not requests:
                yield LLMChunk(type=LLMChunkType.TOKEN, text="Here is the result.")
            yield LLMChunk(type=LLMChunkType.DONE)

    provider = WebThenAnswer()
    dispatch = AsyncMock(side_effect=[search_result, page_result])
    persist = AsyncMock(return_value="reply-id")
    audit = AsyncMock()
    events = await _run_signed_in_web(provider, dispatch, persist, audit)

    assert dispatch.await_count == 2
    assert [event["tool"] for event in events if event["type"] == "tool_start"] == ["search_web", "fetch_web_page"]
    observations = [message.content for message in provider.calls[-1] if message.role == Role.TOOL]
    saved_search = persist.await_args.kwargs["turn_executed_tools"][0]
    if search_outcome == "success":
        snippet = json.loads(observations[0])[0]
        assert snippet["url"] == url and len(snippet["snippet"]) < 400
        assert observations[1] == observations[3]
        assert saved_search["result"] == search_result
        assert "search_web" in provider.tool_names[1]
    else:
        assert "search_web" not in provider.tool_names[1]
        assert "fetch_web_page" in provider.tool_names[1]
        assert "unavailable" in json.loads(observations[1])["error"]
        assert next(event for event in events if event["type"] == "tool_end")["error"] is True
        assert saved_search["status"] == "error"
        assert audit.await_args_list[0].kwargs["status"] == ("TIMEOUT" if search_outcome == "timeout" else "FAILED")
    assert observations[3] == "Already retrieved in this turn. Use the earlier result."
    assert json.loads(observations[2]) == page_result
    assert events[-1]["type"] == "done"


@pytest.mark.asyncio
async def test_venice_dolphin_plain_chat_does_not_send_tool_fields():
    model = "cognitivecomputations/dolphin-mistral-24b-venice-edition"
    provider = OpenAICompatibleProvider("aicredits-" + model.replace("/", "-"), model)
    requests = []
    stream = [
        'data: {"choices":[{"delta":{"content":"Hello!"}}]}',
        "data: [DONE]",
    ]
    dispatch = AsyncMock()
    with patch("app.providers.openai_provider.httpx.AsyncClient", _make_mock_stream_client(stream, requests)):
        events = await _run_signed_in_web(
            provider, dispatch, AsyncMock(return_value="reply-id"), AsyncMock(), prompt="Build a timer app",
        )

    payload, = requests
    assert payload["model"] == model
    assert "tools" not in payload and "tool_choice" not in payload
    assert "manage_artifact" not in json.dumps(payload["messages"])
    assert "self-contained source code" in json.dumps(payload["messages"])
    dispatch.assert_not_awaited()
    assert events[-1]["type"] == "done"


@pytest.mark.asyncio
async def test_parallel_tool_batch_costs_one_round_and_caps_batch_and_expensive_tools():
    class ParallelBatcher(ToolThenAnswer):
        async def stream_chat(self, messages, system_instruction, tools=None, temperature=0.2):
            self.calls.append([t.name for t in (tools or [])])
            if len(self.calls) == 1:
                for i in range(4):
                    yield LLMChunk(type=LLMChunkType.TOOL_CALL, tool_call={
                        "id": f"calc-{i}", "name": "calculator", "args": {"expression": f"{i} + 1"},
                    })
            else:
                yield LLMChunk(type=LLMChunkType.TOKEN, text="Batched.")
            yield LLMChunk(type=LLMChunkType.DONE)

    provider = ParallelBatcher()
    saved = []
    with patch("app.orchestrator.agent.settings.MAX_TOOL_ROUNDS_PER_TURN", 2), \
         patch("app.orchestrator.agent.settings.MAX_TOOL_CALLS_PER_ROUND", 3), \
         patch("app.orchestrator.agent.LLMProviderRegistry.get_provider", return_value=provider), \
         patch("app.db.guest_sessions.append_guest_turn", AsyncMock(side_effect=lambda **kw: saved.append(kw))):
        orch = AgentOrchestrator(db=None, session_id="batch-cap", user_id=None, model_id="gemini-3.5-flash-lite")
        events = [raw async for raw in orch.run_stream("batch math")]

    assert orch.loop_limiter.current_turn == 1
    assert sum(e["type"] == "tool_end" for e in events) == 3
    assert events[-1]["type"] == "done"

    class WebCapper(ToolThenAnswer):
        async def stream_chat(self, messages, system_instruction, tools=None, temperature=0.2):
            self.calls.append([t.name for t in (tools or [])])
            if len(self.calls) == 1:
                yield LLMChunk(type=LLMChunkType.TOOL_CALL, tool_call={"id": "w1", "name": "search_web", "args": {"query": "q1"}})
                yield LLMChunk(type=LLMChunkType.TOOL_CALL, tool_call={"id": "w2", "name": "search_web", "args": {"query": "q2"}})
            else:
                yield LLMChunk(type=LLMChunkType.TOKEN, text="Done.")
            yield LLMChunk(type=LLMChunkType.DONE)

    dispatch = AsyncMock(return_value=[{"title": "Hit", "url": "https://example.com"}])
    with patch("app.orchestrator.agent.settings.MAX_WEB_SEARCH_CALLS_PER_TURN", 1):
        web_events = await _run_signed_in_web(WebCapper(), dispatch, AsyncMock(return_value="id"), AsyncMock(), space_id="sp")
    assert dispatch.await_count == 1
    assert web_events[-1]["type"] == "done"


@pytest.mark.asyncio
@pytest.mark.parametrize("reason", ["deadline", "context_window"])
async def test_graceful_wrap_up_on_deadline_and_context_threshold(reason):
    from app.orchestrator.generation import WRAP_UP_INSTRUCTION

    orch_ref = {}

    class MultiRound(ToolThenAnswer):
        async def stream_chat(self, messages, system_instruction, tools=None, temperature=0.2):
            self.calls.append((list(messages), tools))
            if len(self.calls) == 1:
                if reason == "deadline":
                    orch_ref["orch"].loop_limiter.started_at -= 125.0
                yield LLMChunk(type=LLMChunkType.USAGE, usage={
                    "input_tokens": 900 if reason == "context_window" else 10,
                    "output_tokens": 10,
                })
                yield LLMChunk(type=LLMChunkType.TOOL_CALL, tool_call={
                    "id": "c1", "name": "calculator", "args": {"expression": "6 * 7"},
                })
            else:
                yield LLMChunk(type=LLMChunkType.TOKEN, text="Synthesized.")
            yield LLMChunk(type=LLMChunkType.DONE)

    provider = MultiRound()
    saved = []
    with patch("app.orchestrator.agent.LLMProviderRegistry.get_provider", return_value=provider), \
         patch("app.db.guest_sessions.append_guest_turn", AsyncMock(side_effect=lambda **kw: saved.append(kw))):
        orch = AgentOrchestrator(db=None, session_id="wrap-test", user_id=None, model_id="gemini-3.5-flash-lite")
        orch_ref["orch"] = orch
        orch.model_spec = type(orch.model_spec)(
            **{**vars(orch.model_spec), "context_window": 1000}
        ) if orch.model_spec else None
        events = [raw async for raw in orch.run_stream("calculate")]

    assert len(provider.calls) == 2
    assert provider.calls[1][1] is None
    assert WRAP_UP_INSTRUCTION in provider.calls[1][0][-1].content
    assert not any(e.get("code") == "tool_limit" for e in events)
    assert events[-1]["type"] == "done"


@pytest.mark.asyncio
async def test_duplicate_tool_call_returns_hint_without_burning_round():
    class DuplicateCaller(ToolThenAnswer):
        async def stream_chat(self, messages, system_instruction, tools=None, temperature=0.2):
            self.calls.append(list(messages))
            if len(self.calls) in (1, 2):
                yield LLMChunk(type=LLMChunkType.TOOL_CALL, tool_call={
                    "id": f"c{len(self.calls)}", "name": "calculator", "args": {"expression": "6 * 7"},
                })
            else:
                yield LLMChunk(type=LLMChunkType.TOKEN, text="42.")
            yield LLMChunk(type=LLMChunkType.DONE)

    provider = DuplicateCaller()
    saved = []
    with patch("app.orchestrator.agent.LLMProviderRegistry.get_provider", return_value=provider), \
         patch("app.db.guest_sessions.append_guest_turn", AsyncMock(side_effect=lambda **kw: saved.append(kw))):
        orch = AgentOrchestrator(db=None, session_id="dup-test", user_id=None, model_id="gemini-3.5-flash-lite")
        events = [raw async for raw in orch.run_stream("6 * 7")]

    assert orch.loop_limiter.current_turn == 1
    assert sum(e["type"] == "tool_end" for e in events) == 1
    assert "Already called with the same arguments" in provider.calls[2][-1].content
    assert events[-1]["type"] == "done"


async def test_closing_orchestrator_closes_provider_before_saving_stopped_reply():
    provider = Looping()
    orch = AgentOrchestrator(db=None, session_id="agent-close-test", user_id=None, provider=provider)

    async def save_reply(**kwargs):
        assert provider.closed
        return "stopped-reply"

    with patch.object(orch.turn_persistence, "save_reply", AsyncMock(side_effect=save_reply)) as save:
        stream = orch.run_stream("generate a reply")
        while (await anext(stream))["type"] != "token":
            pass
        assert not provider.closed
        await stream.aclose()
        assert provider.closed
        save.assert_awaited_once()


@pytest.mark.asyncio
async def test_exact_link_precedes_optional_search():
    url = "https://github.com/np-19/"

    class Compare(ToolThenAnswer):
        async def stream_chat(self, messages, system_instruction, tools=None, temperature=0.2):
            self.calls.append(list(messages))
            if len(self.calls) == 1:
                assert "Fetched projects" in messages[-1].content
                assert "search_past_conversations" not in {tool.name for tool in tools}
                assert {"search_web", "fetch_web_page"} <= {tool.name for tool in tools}
                yield LLMChunk(type=LLMChunkType.TOOL_CALL, tool_call={
                    "id": "extra", "name": "search_web", "args": {"query": "similar projects"},
                })
            else:
                assert "unrelated" in messages[-1].content
                assert "example.org" not in messages[-1].content
                yield LLMChunk(type=LLMChunkType.TOKEN, text="Comparison")
            yield LLMChunk(type=LLMChunkType.DONE)

    dispatch = AsyncMock(side_effect=[{"url": url, "content": "Fetched projects"}, [{"url": "https://example.org"}]])
    events = await _run_signed_in_web(Compare(), dispatch, AsyncMock(return_value="reply-id"), AsyncMock(),
                                      prompt=f"{url} what are my best projects?")
    assert [event["tool"] for event in events if event["type"] == "tool_start"] == ["fetch_web_page", "search_web"]
    assert dispatch.await_args_list[0].kwargs["url"] == url
    assert events[-1]["type"] == "done"


@pytest.mark.asyncio
async def test_strict_space_never_prefetches_links(monkeypatch):
    class LocalOnly(ToolThenAnswer):
        async def stream_chat(self, messages, system_instruction, tools=None, temperature=0.2):
            assert not {"search_web", "fetch_web_page"}.intersection(tool.name for tool in tools)
            yield LLMChunk(type=LLMChunkType.TOKEN, text="Local sources only.")
            yield LLMChunk(type=LLMChunkType.DONE)

    monkeypatch.setitem(EMPTY_SCOPE, "strict_kb_only", True)
    dispatch = AsyncMock()
    events = await _run_signed_in_web(
        LocalOnly(), dispatch, AsyncMock(return_value="reply-id"), AsyncMock(),
        prompt="https://snipr.live/mygithub", space_id="strict",
    )
    dispatch.assert_not_called()
    assert events[-1]["type"] == "done"
