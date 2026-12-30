"""Stream provider rounds, yielding observations until the turn is terminal."""
from collections.abc import AsyncIterator
import json
import uuid
from typing import Any, Dict, List, Optional

from app.orchestrator.repetition import find_loop
from app.orchestrator.tool_executor import ToolBatch, ToolExecutor
from app.orchestrator.turn_lifecycle import TurnLifecycle
from app.orchestrator.turn_state import StreamEvent
from app.presentation.compact import estimate_tokens
from app.providers import LLMChunkType, LLMMessage, Role
from app.providers.base import BaseLLMProvider
from app.tools.tool_history import ToolHistoryOutputFilter
from app.tools.ui_tool import extract_streamable_svg


async def generate(provider: BaseLLMProvider, executor: ToolExecutor, lifecycle: TurnLifecycle) -> AsyncIterator[StreamEvent]:
    turn = lifecycle.turn
    messages = turn.model.messages
    system_instruction = turn.model.system_instruction
    full_text = turn.text
    lookup_query = turn.model.lookup_query
    available_tools = executor.declarations()
    while True:
        function_calls: List[Dict[str, Any]] = []
        pre_announced_ids: set[str] = set()
        last_svg_frames: Dict[str, str] = {}
        text_accumulator: List[str] = []
        history_filter = ToolHistoryOutputFilter()
        round_text_start = len(full_text)
        failure: StreamEvent | None = None
        loop_cut: Optional[int] = None
        finish_reason: Optional[str] = None
        reported_usage = None
        observed_output_chars = 0
        chars_since_loop_check = 0
        tools_left = 0 if lookup_query else executor.loop_limiter.remaining
        round_tools = available_tools if tools_left and available_tools else None
        turn.usage.context_tokens = None
        turn.usage.context_estimated = False

        llm_stream = provider.stream_chat(
            messages=messages,
            system_instruction=system_instruction,
            tools=round_tools,
            temperature=0.2
        )
        async for chunk in llm_stream:
            if chunk.type == LLMChunkType.TOKEN and chunk.text:
                observed_output_chars += len(chunk.text)
                text = history_filter.feed(chunk.text)
                if not text:
                    continue
                text_accumulator.append(text)
                turn.reasoning.end()
                full_text.append(text)
                yield {'type': 'token', 'text': text}
                chars_since_loop_check += len(text)
                if chars_since_loop_check >= 400:
                    chars_since_loop_check = 0
                    loop_cut = find_loop("".join(text_accumulator))
                    if loop_cut is not None:
                        break
            elif chunk.type == LLMChunkType.REASONING and chunk.text:
                turn.reasoning.append(chunk.text)
                observed_output_chars += len(chunk.text)
                yield {'type': 'reasoning', 'text': chunk.text}
            elif chunk.type == LLMChunkType.TOOL_START and chunk.tool_call:
                turn.reasoning.end()
                t_id = chunk.tool_call.get("id")
                t_name = chunk.tool_call.get("name", "")
                if t_id and t_name and t_id not in pre_announced_ids:
                    pre_announced_ids.add(t_id)
                    yield {'type': 'tool_start', 'tool': t_name, 'args': {}}
            elif chunk.type == LLMChunkType.TOOL_DELTA and chunk.tool_call:
                t_id = chunk.tool_call.get("id") or "svg-stream"
                svg_frame = extract_streamable_svg(chunk.tool_call.get("partial_args", ""))
                if svg_frame and last_svg_frames.get(t_id) != svg_frame["code"]:
                    last_svg_frames[t_id] = svg_frame["code"]
                    yield {'type': 'ui_stream', 'id': t_id, 'tier': 'svg', 'title': svg_frame['title'], 'code': svg_frame['code']}
            elif chunk.type == LLMChunkType.TOOL_CALL and chunk.tool_call:
                turn.reasoning.end()
                call = chunk.tool_call
                function_calls.append({
                    "id": call.get("id") or str(uuid.uuid4()),
                    "name": call.get("name", ""),
                    "args": call.get("args", {}),
                    **{key: call[key] for key in ("gemini_thought_signature", "gemini_call_id") if call.get(key)},
                })
            elif chunk.type == LLMChunkType.USAGE and chunk.usage:
                reported_usage = chunk.usage
            elif chunk.type == LLMChunkType.DONE:
                finish_reason = chunk.finish_reason
            elif chunk.type == LLMChunkType.ERROR:
                failure = {
                    "type": "error",
                    "message": chunk.error if chunk.error_code else f"LLM Generation Error: {chunk.error}",
                    "code": chunk.error_code or "stream_error",
                    "retryable": True if chunk.retryable is None else chunk.retryable,
                    "request_id": lifecycle.request_id,
                }
                break

        if failure is None and loop_cut is None:
            tail = history_filter.finish()
            if tail:
                text_accumulator.append(tail)
                full_text.append(tail)
                yield {'type': 'token', 'text': tail}

        if failure is None or reported_usage is not None:
            if reported_usage is None:
                estimated_input = len(system_instruction) // 4 + sum(
                    estimate_tokens({"content": message.content, "meta": {"attachments": message.attachments}})
                    for message in messages
                )
                observed_output_chars += sum(len(json.dumps(call["args"])) for call in function_calls)
                reported_usage = {
                    "input_tokens": max(1, estimated_input),
                    "output_tokens": max(1, observed_output_chars // 4) if observed_output_chars else 0,
                    "estimated": True,
                }
            turn.usage.record_round(reported_usage)
            if failure is None:
                yield {'type': 'usage', 'usage': turn.usage.snapshot()}

        batch = ToolBatch()
        if failure is None and loop_cut is None and function_calls:
            batch = executor.validate_batch(function_calls, round_tools, tools_left, provider.model_id)
            if batch.error:
                failure = {"type": "error", "message": batch.message, "code": batch.error,
                           "retryable": False, "request_id": lifecycle.request_id}

        if failure is not None:
            await lifecycle.fail()
            await llm_stream.aclose()
            yield failure
            return

        if loop_cut is not None:
            # The model is repeating itself: stop it, keep the text up to where
            # the loop starts, and save the reply marked as cut off.
            await llm_stream.aclose()
            final_round_text = "".join(text_accumulator)[:loop_cut]
            prefix = "".join(full_text[:round_text_start])
            final_text = prefix + final_round_text
            full_text[:] = [final_text]
            yield {'type': 'replace_text', 'text': final_text}
            yield await lifecycle.finish("repetition")
            break

        assistant_text = "".join(text_accumulator)
        if assistant_text or batch.calls:
            # Preserve signed provider payloads exactly. Execute only validated arguments.
            messages.append(LLMMessage(
                role=Role.ASSISTANT, content=assistant_text,
                tool_calls=[call.original for call in batch.calls],
            ))

        # If no function calls requested, this turn is completed
        if not batch.calls and not batch.recovery:
            yield await lifecycle.finish("length" if finish_reason == "length" else None)
            break

        async for event in executor.execute(batch.calls, pre_announced_ids):
            yield event
        if executor.search_unavailable:
            available_tools = [tool for tool in available_tools if tool.name != "search_web"]

        if batch.recovery:
            # Keep rejected names out of provider history. A tool response would require replaying them.
            messages.append(LLMMessage(role=Role.USER, content=batch.recovery))
