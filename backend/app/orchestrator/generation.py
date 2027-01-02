"""Stream provider rounds, yielding observations until the turn is terminal."""
from collections.abc import AsyncIterator
from contextlib import aclosing
from dataclasses import dataclass, field
import json
import uuid

import anyio
from typing import Any, Dict, List, Optional

from app.core.config import settings
from app.orchestrator.repetition import find_loop
from app.orchestrator.tool_executor import ToolBatch, ToolExecutor
from app.orchestrator.turn_lifecycle import TurnLifecycle
from app.orchestrator.turn_state import StreamEvent
from app.presentation.compact import estimate_tokens
from app.providers import LLMChunkType, LLMMessage, Role
from app.providers.base import BaseLLMProvider
from app.tools.tool_history import ToolHistoryOutputFilter
from app.tools.ui_tool import extract_streamable_svg


WRAP_UP_INSTRUCTION = (
    "You have reached the tool limit for this turn. Do not request any more tools. "
    "Synthesize your final answer now from the information already gathered, and note any remaining gaps."
)
WRAP_UP_FALLBACK_TEXT = (
    "I reached the tool limit for this turn before completing additional lookups. "
    "Please ask a follow-up question if you would like me to continue."
)


@dataclass
class _RoundState:
    round_text_start: int
    function_calls: List[Dict[str, Any]] = field(default_factory=list)
    pre_announced_ids: set[str] = field(default_factory=set)
    last_svg_frames: Dict[str, str] = field(default_factory=dict)
    text_accumulator: List[str] = field(default_factory=list)
    history_filter: ToolHistoryOutputFilter = field(default_factory=ToolHistoryOutputFilter)
    failure: StreamEvent | None = None
    loop_cut: Optional[int] = None
    finish_reason: Optional[str] = None
    reported_usage: Optional[Dict[str, Any]] = None
    observed_output_chars: int = 0
    chars_since_loop_check: int = 0


def _has_prior_tool_work(wrap_up_sent: bool, lookup_query: Any, executor: ToolExecutor) -> bool:
    return wrap_up_sent or (
        not lookup_query and (executor.loop_limiter.current_turn > 0 or executor.executed_tool_calls > 0)
    )


def _resolve_round_budget(
    *,
    lookup_query: Any,
    available_tools: List[Any],
    executor: ToolExecutor,
    context_window: int,
    last_context_tokens: int | None,
    wrap_up_sent: bool,
    messages: List[LLMMessage],
) -> tuple[Optional[List[Any]], int, bool]:
    wrap_up_reason: Optional[str] = None
    if not lookup_query and available_tools:
        if executor.loop_limiter.remaining <= 0:
            wrap_up_reason = "round_budget"
        elif executor.loop_limiter.deadline_exceeded:
            wrap_up_reason = "deadline"
        elif (
            context_window > 0
            and last_context_tokens is not None
            and last_context_tokens >= int(context_window * settings.TURN_CONTEXT_WRAP_RATIO)
        ):
            wrap_up_reason = "context_window"

    if wrap_up_reason is not None:
        if not wrap_up_sent and (
            _has_prior_tool_work(wrap_up_sent, lookup_query, executor)
            or wrap_up_reason in {"deadline", "context_window"}
        ):
            messages.append(LLMMessage(role=Role.USER, content=WRAP_UP_INSTRUCTION))
            wrap_up_sent = True
        return None, 0, wrap_up_sent

    tools_left = 0 if lookup_query else executor.loop_limiter.remaining
    round_tools = available_tools if tools_left and available_tools else None
    return round_tools, tools_left, wrap_up_sent


def _estimate_round_usage(
    system_instruction: str,
    messages: List[LLMMessage],
    state: _RoundState,
) -> Dict[str, Any]:
    estimated_input = len(system_instruction) // 4 + sum(
        estimate_tokens({"content": message.content, "meta": {"attachments": message.attachments}})
        for message in messages
    )
    output_chars = state.observed_output_chars + sum(
        len(json.dumps(call["args"])) for call in state.function_calls
    )
    return {
        "input_tokens": max(1, estimated_input),
        "output_tokens": max(1, output_chars // 4) if output_chars else 0,
        "estimated": True,
    }


def _validate_round_calls(
    *,
    state: _RoundState,
    executor: ToolExecutor,
    round_tools: Optional[List[Any]],
    tools_left: int,
    model_id: str,
    wrap_up_sent: bool,
    lookup_query: Any,
    request_id: str,
) -> tuple[ToolBatch, bool, StreamEvent | None]:
    if state.failure is not None or state.loop_cut is not None or not state.function_calls:
        return ToolBatch(), False, state.failure

    batch = executor.validate_batch(state.function_calls, round_tools, tools_left, model_id)
    if batch.error == "tool_limit":
        if _has_prior_tool_work(wrap_up_sent, lookup_query, executor):
            return batch, True, None
        return batch, False, {
            "type": "error",
            "message": batch.message,
            "code": batch.error,
            "retryable": False,
            "request_id": request_id,
        }
    if batch.error:
        return batch, False, {
            "type": "error",
            "message": batch.message,
            "code": batch.error,
            "retryable": False,
            "request_id": request_id,
        }
    return batch, False, None


def _prune_unavailable_tools(available_tools: List[Any], executor: ToolExecutor) -> List[Any]:
    if executor.search_unavailable:
        available_tools = [tool for tool in available_tools if tool.name != "search_web"]
    exhausted = executor.loop_limiter.exhausted_tools()
    if exhausted:
        available_tools = [tool for tool in available_tools if tool.name not in exhausted]
    return available_tools


async def generate(provider: BaseLLMProvider, executor: ToolExecutor, lifecycle: TurnLifecycle) -> AsyncIterator[StreamEvent]:
    turn = lifecycle.turn
    messages = turn.model.messages
    full_text = turn.text
    lookup_query = turn.model.lookup_query
    available_tools = executor.declarations()
    wrap_up_sent = False
    last_context_tokens: int | None = None

    while True:
        state = _RoundState(round_text_start=len(full_text))
        round_tools, tools_left, wrap_up_sent = _resolve_round_budget(
            lookup_query=lookup_query,
            available_tools=available_tools,
            executor=executor,
            context_window=turn.usage.context_window,
            last_context_tokens=last_context_tokens,
            wrap_up_sent=wrap_up_sent,
            messages=messages,
        )

        turn.usage.context_tokens = None
        turn.usage.context_estimated = False

        system_instruction = executor.round_instructions(round_tools)
        llm_stream = provider.stream_chat(
            messages=messages,
            system_instruction=system_instruction,
            tools=round_tools,
            temperature=0.2,
        )
        try:
            async for chunk in llm_stream:
                if chunk.type == LLMChunkType.TOKEN and chunk.text:
                    state.observed_output_chars += len(chunk.text)
                    text = state.history_filter.feed(chunk.text)
                    if not text:
                        continue
                    state.text_accumulator.append(text)
                    turn.reasoning.end()
                    full_text.append(text)
                    yield {'type': 'token', 'text': text}
                    state.chars_since_loop_check += len(text)
                    if state.chars_since_loop_check >= 400:
                        state.chars_since_loop_check = 0
                        state.loop_cut = find_loop("".join(state.text_accumulator))
                        if state.loop_cut is not None:
                            break
                elif chunk.type == LLMChunkType.REASONING and chunk.text:
                    turn.reasoning.append(chunk.text)
                    state.observed_output_chars += len(chunk.text)
                    yield {'type': 'reasoning', 'text': chunk.text}
                elif chunk.type == LLMChunkType.TOOL_START and chunk.tool_call:
                    turn.reasoning.end()
                    t_id = chunk.tool_call.get("id")
                    t_name = chunk.tool_call.get("name", "")
                    if t_id and t_name and t_id not in state.pre_announced_ids:
                        state.pre_announced_ids.add(t_id)
                        yield {'type': 'tool_start', 'tool': t_name, 'args': {}}
                elif chunk.type == LLMChunkType.TOOL_DELTA and chunk.tool_call:
                    t_id = chunk.tool_call.get("id") or "svg-stream"
                    svg_frame = extract_streamable_svg(chunk.tool_call.get("partial_args", ""))
                    if svg_frame and state.last_svg_frames.get(t_id) != svg_frame["code"]:
                        state.last_svg_frames[t_id] = svg_frame["code"]
                        yield {'type': 'ui_stream', 'id': t_id, 'tier': 'svg', 'title': svg_frame['title'], 'code': svg_frame['code']}
                elif chunk.type == LLMChunkType.TOOL_CALL and chunk.tool_call:
                    turn.reasoning.end()
                    call = chunk.tool_call
                    state.function_calls.append({
                        "id": call.get("id") or str(uuid.uuid4()),
                        "name": call.get("name", ""),
                        "args": call.get("args", {}),
                        **{key: call[key] for key in ("gemini_thought_signature", "gemini_call_id") if call.get(key)},
                    })
                elif chunk.type == LLMChunkType.USAGE and chunk.usage:
                    state.reported_usage = chunk.usage
                elif chunk.type == LLMChunkType.DONE:
                    state.finish_reason = chunk.finish_reason
                elif chunk.type == LLMChunkType.ERROR:
                    state.failure = {
                        "type": "error",
                        "message": chunk.error if chunk.error_code else f"LLM Generation Error: {chunk.error}",
                        "code": chunk.error_code or "stream_error",
                        "retryable": True if chunk.retryable is None else chunk.retryable,
                        "request_id": lifecycle.request_id,
                    }
                    break
        finally:
            with anyio.CancelScope(shield=True):
                await llm_stream.aclose()

        if state.failure is None and state.loop_cut is None:
            tail = state.history_filter.finish()
            if tail:
                state.text_accumulator.append(tail)
                full_text.append(tail)
                yield {'type': 'token', 'text': tail}

        if state.failure is None or state.reported_usage is not None:
            reported_usage = state.reported_usage or _estimate_round_usage(system_instruction, messages, state)
            turn.usage.record_round(reported_usage)
            last_context_tokens = turn.usage.context_tokens
            if state.failure is None:
                yield {'type': 'usage', 'usage': turn.usage.snapshot()}

        batch, graceful_wrap_up, failure = _validate_round_calls(
            state=state,
            executor=executor,
            round_tools=round_tools,
            tools_left=tools_left,
            model_id=provider.model_id,
            wrap_up_sent=wrap_up_sent,
            lookup_query=lookup_query,
            request_id=lifecycle.request_id,
        )

        if failure is not None:
            await lifecycle.fail()
            yield failure
            return

        if graceful_wrap_up:
            assistant_text = "".join(state.text_accumulator)
            if not wrap_up_sent:
                if assistant_text:
                    messages.append(LLMMessage(role=Role.ASSISTANT, content=assistant_text))
                messages.append(LLMMessage(role=Role.USER, content=WRAP_UP_INSTRUCTION))
                wrap_up_sent = True
                continue
            if not "".join(full_text).strip():
                full_text.append(WRAP_UP_FALLBACK_TEXT)
                yield {'type': 'token', 'text': WRAP_UP_FALLBACK_TEXT}
            yield await lifecycle.finish()
            break

        if state.loop_cut is not None:
            # The model is repeating itself: stop it, keep the text up to where
            # the loop starts, and save the reply marked as cut off.
            final_round_text = "".join(state.text_accumulator)[:state.loop_cut]
            prefix = "".join(full_text[:state.round_text_start])
            final_text = prefix + final_round_text
            full_text[:] = [final_text]
            yield {'type': 'replace_text', 'text': final_text}
            yield await lifecycle.finish("repetition")
            break

        assistant_text = "".join(state.text_accumulator)
        if assistant_text or batch.calls:
            # Preserve signed provider payloads exactly. Execute only validated arguments.
            messages.append(LLMMessage(
                role=Role.ASSISTANT, content=assistant_text,
                tool_calls=[call.original for call in batch.calls],
            ))

        # If no function calls requested, this turn is completed
        if not batch.calls and not batch.recovery:
            yield await lifecycle.finish("length" if state.finish_reason == "length" else None)
            break

        before_exec = len(messages)
        async with aclosing(executor.execute(batch.calls, state.pre_announced_ids)) as events:
            async for event in events:
                yield event
        if last_context_tokens is not None and len(messages) > before_exec:
            last_context_tokens += sum(
                estimate_tokens({"content": msg.content, "meta": {"attachments": msg.attachments}})
                for msg in messages[before_exec:]
            )
        available_tools = _prune_unavailable_tools(executor.declarations(), executor)

        if batch.recovery:
            # Keep rejected names out of provider history. A tool response would require replaying them.
            messages.append(LLMMessage(role=Role.USER, content=batch.recovery))
