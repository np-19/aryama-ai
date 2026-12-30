import time
import json
import asyncio
import anyio
import uuid
import logging
from datetime import datetime
from typing import AsyncGenerator, Dict, Any, List, Optional
from sqlalchemy.ext.asyncio import AsyncSession

from app.orchestrator.repetition import find_loop
from app.core.config import settings
from app.services.attachment_storage import load_attached_images
from app.services.chat_turns import ChatTurnPersistence, SaveFailure
from app.orchestrator.registry import tool_registry
from app.orchestrator.loop_limiter import LoopLimiter
from app.presentation.compact import estimate_tokens, fit_history
from app.orchestrator.context_compactor import KEEP_RECENT_SHARE, split_for_compaction, summarize, summary_block

from app.providers import LLMProviderRegistry, Role, LLMMessage, LLMChunkType, find_model_spec


# Ensure tool modules are imported so tools are registered
import app.tools.calculator
import app.tools.clock
from app.tools.web_search import search_results_for_model, simple_web_query
import app.tools.code_executor
import app.tools.file_search
import app.tools.github_tools
import app.tools.memory_tool
import app.tools.progress_tool
from app.tools.ui_tool import extract_streamable_svg
import app.tools.tool_history
from app.tools.tool_history import TOOL_HISTORY_NOTE, ToolHistoryOutputFilter, annotate_history

from app.orchestrator.prompts import build_prompts, memory_context, space_context
from app.orchestrator.turn_state import Phase, StreamEvent, TurnState
from app.orchestrator.turn_context import TurnContext
from app.orchestrator.tool_executor import ToolExecutor


# Share of the model's context window that past messages may fill. The rest is for
# the system prompt, tool declarations, tool results in this turn, and the reply.
HISTORY_SHARE = 0.6
logger = logging.getLogger(__name__)


class AgentOrchestrator(TurnContext):
    def __init__(
        self,
        db: AsyncSession,
        session_id: str,
        user_id: Optional[str],
        space_id: Optional[str] = None,
        model_id: Optional[str] = None,
        client_timezone: Optional[str] = None,
        thinking: Optional[str] = None,
        provider=None,
        model_spec=None,
        prompt_id: Optional[str] = None,
        edited_message_id: Optional[str] = None,
        regenerate_message_id: Optional[str] = None,
        memory_excluded: bool = False,
        request_id: Optional[str] = None,
    ):
        self.turn = TurnState()
        self.memory_excluded = memory_excluded
        self.request_id = request_id or str(uuid.uuid4())
        self.prompt_id = prompt_id
        self.db = db
        self.session_id = session_id
        self.user_id = user_id
        self.space_id = space_id
        self.model_id = model_id
        self.client_timezone = client_timezone
        self.provider = provider if provider is not None else LLMProviderRegistry.get_provider(model_id, thinking=thinking)
        self.model_spec = model_spec
        # Set by the stream endpoint; .deleted turns True when the chat is deleted mid-reply.
        self.active_stream = None
        self.turn_persistence = ChatTurnPersistence(
            session_id=session_id,
            user_id=user_id,
            model_id=self.provider.model_id,
            prompt_id=prompt_id,
            edited_message_id=edited_message_id,
            regenerate_message_id=regenerate_message_id,
            session_deleted=self._session_deleted,
        )
        self.loop_limiter = LoopLimiter(max_turns=settings.MAX_TOOL_CALLS_PER_TURN)

    def _session_deleted(self) -> bool:
        return bool(self.active_stream is not None and self.active_stream.deleted)

    async def run_stream(
        self,
        user_prompt: str,
        chat_history: List[Dict[str, Any]] = None,
        image_bytes: Optional[bytes] = None,
        image_mime: Optional[str] = None,
        image_attachments: Optional[List[Dict[str, Any]]] = None,
        image_attachment_meta: Optional[Dict[str, Any]] = None,
        image_attachment_metas: Optional[List[Dict[str, Any]]] = None,
        user_message_already_persisted: bool = False,
        undo_on_stop: bool = True,
    ) -> AsyncGenerator[StreamEvent, None]:
        """
        Stream typed events and handle Stop during preparation or generation.
        """
        self.turn = TurnState()
        try:
            async for event in self._run_turn(
                user_prompt,
                chat_history=chat_history,
                image_bytes=image_bytes,
                image_mime=image_mime,
                image_attachments=image_attachments,
                image_attachment_meta=image_attachment_meta,
                image_attachment_metas=image_attachment_metas,
                user_message_already_persisted=user_message_already_persisted,
                undo_on_stop=undo_on_stop,
            ):
                yield event
        except (asyncio.CancelledError, GeneratorExit):
            # Stop: the server cancels the stream (CancelledError) or, if the disconnect
            # landed while it was sending, closes it later (GeneratorExit). Either way the
            # clean-up is shielded, since every await is cancelled along with the stream.
            if self.turn.phase is Phase.ACTIVE:
                with anyio.CancelScope(shield=True):
                    await self._handle_stop(user_prompt, undo_on_stop, user_message_already_persisted,
                                            image_attachment_metas, image_attachment_meta)
            raise

    def _extract_reasoning(self) -> tuple[Optional[str], Optional[int]]:
        """Return (capped_reasoning_text, duration_ms) for the current turn, or (None, None)."""
        live = self.turn
        raw = "".join(live.reasoning or []).strip()
        if not raw:
            return None, None
        max_chars = 32_000
        if len(raw) > max_chars:
            raw = raw[: max_chars - 1].rstrip() + "…"
        started = live.reasoning_started
        if started is None:
            return raw, None
        ended = live.reasoning_ended or time.perf_counter()
        return raw, max(0, round((ended - started) * 1000))

    async def _handle_stop(self, user_prompt, undo_on_stop, user_message_already_persisted,
                           image_attachment_metas, image_attachment_meta) -> None:
        if self._session_deleted():
            return  # the chat was deleted: there is nothing to keep or undo
        live = self.turn
        partial_text = "".join(live.text)
        if partial_text.strip() or not undo_on_stop:
            await self._finish_reply(user_prompt, user_message_already_persisted, image_attachment_metas,
                                     image_attachment_meta, "stopped")
        else:
            await self.turn_persistence.discard_unanswered_prompt()
            self.turn.phase = Phase.DISCARDED

    async def _finish_reply(self, user_prompt, user_message_already_persisted, image_attachment_metas,
                            image_attachment_meta, stop_reason=None) -> StreamEvent:
        live = self.turn
        usage = live.usage.snapshot()
        reasoning_text, reasoning_ms = self._extract_reasoning()
        message_id = await self.turn_persistence.save_reply(
            final_text="".join(live.text),
            user_prompt=user_prompt,
            turn_executed_tools=live.tools,
            turn_images=live.images,
            turn_usage=usage,
            mem_ctx=live.mem_ctx,
            image_attachment_metas=image_attachment_metas,
            image_attachment_meta=image_attachment_meta,
            current_img_atts=live.img_atts,
            interrupted=bool(stop_reason),
            stop_reason=stop_reason,
            user_message_already_persisted=user_message_already_persisted,
            reasoning=reasoning_text,
            reasoning_duration_ms=reasoning_ms,
        )
        if not isinstance(message_id, str) or not message_id:
            failed = not isinstance(message_id, SaveFailure) or message_id is SaveFailure.WRITE_FAILED
            live.phase = Phase.FAILED if failed else Phase.SUPERSEDED
            return {
                "type": "error", "request_id": self.request_id, "retryable": failed,
                "code": "persistence_failed" if failed else "reply_superseded",
                "message": "Could not save the reply." if failed else "This reply was not saved. Refresh the chat.",
            }
        live.phase = Phase.SAVED
        return {"type": "done", "duration_ms": round((time.perf_counter() - live.started) * 1000, 1),
                "model": self.provider.model_id, "usage": usage, "message_id": message_id,
                "stop_reason": stop_reason}

    async def _prepare_messages(self, user_prompt, chat_history, image_bytes, image_mime,
                                image_attachments, mode, system_instruction, turn_context):
        lookup_query = self.turn.lookup_query
        mem_ctx = self.turn.mem_ctx
        turn_executed_tools = self.turn.tools
        # 2. Build domain messages list
        model_spec = self.model_spec or find_model_spec(self.provider.model_id)
        supports_vision = model_spec.supports_vision if model_spec else False
        supports_tools = model_spec.supports_tools if model_spec else True
        model_context_window = model_spec.context_window if model_spec else 131072

        messages: List[LLMMessage] = []
        history = [] if lookup_query else list(chat_history or [])
        # Earlier replies get one line per tool call they ran; ids are counted over
        # the whole chat so they stay put when old messages are summarized or dropped.
        history, tool_index = annotate_history(history)
        if tool_index:
            system_instruction += TOOL_HISTORY_NOTE
        # Signed-in chats live in Postgres and can keep a compaction summary.
        can_compact = bool(self.user_id and self.session_id and not lookup_query)
        context_summary = ""
        if can_compact:
            context_summary, summary_until = await self._load_context_summary()
            if summary_until:
                history = [
                    m for m in history
                    if isinstance(m.get("created_at"), datetime) and m["created_at"] > summary_until
                ]

        def _history_budget() -> int:
            return (
                int(model_context_window * HISTORY_SHARE)
                - (len(system_instruction) + len(context_summary) + len(turn_context)) // 4
                - estimate_tokens({"content": user_prompt or ""})
            )

        # Compact only at the limit: below it the prompt stays cacheable turn to turn.
        history_budget = _history_budget()
        if can_compact and sum(estimate_tokens(m) for m in history) > history_budget:
            older, recent = split_for_compaction(history, int(history_budget * KEEP_RECENT_SHARE))
            if older and isinstance(older[-1].get("created_at"), datetime):
                compact_args = {"messages": len(older)}
                yield {'type': 'tool_start', 'tool': 'compact_context', 'args': compact_args}
                compact_start = time.perf_counter()
                new_summary, s_usage = await summarize(self.provider, context_summary, older)
                self.turn.usage.input_tokens += s_usage["input_tokens"]
                self.turn.usage.output_tokens += s_usage["output_tokens"]
                self.turn.usage.cached_tokens += s_usage["cached_tokens"]
                self.turn.usage.total_tokens += s_usage["total_tokens"]
                self.turn.usage.llm_calls += s_usage["calls"]
                self.turn.usage.estimated = self.turn.usage.estimated or s_usage["estimated"] or not s_usage["calls"]
                saved = bool(new_summary) and await self._save_context_summary(new_summary, older[-1]["created_at"])
                if saved:
                    context_summary, history = new_summary, recent
                compact_ms = round((time.perf_counter() - compact_start) * 1000, 1)
                compact_result = (
                    {"compacted_messages": len(older), "kept_messages": len(recent)}
                    if saved else {"error": "Could not summarize; the oldest messages are left out instead."}
                )
                turn_executed_tools.append({
                    "name": "compact_context",
                    "tool": "compact_context",
                    "engine": None,
                    "args": compact_args,
                    "result": compact_result,
                    "duration_ms": compact_ms,
                    "status": "success" if saved else "failed",
                })
                yield {'type': 'tool_end', 'tool': 'compact_context', 'engine': None, 'result': compact_result, 'duration_ms': compact_ms, 'error': None if saved else compact_result['error']}
                history_budget = _history_budget()
        system_instruction += summary_block(context_summary)

        if history:
            # Safety net: if compaction is unavailable (guests) or failed, drop the oldest.
            kept_history, dropped = fit_history(history, history_budget)
            if dropped:
                recall = (
                    " Call 'search_past_conversations' if you need something from them."
                    if mode == "normal" and mem_ctx.get("memory_enabled") and mem_ctx.get("allow_history", True) else ""
                )
                system_instruction += (
                    f"\n<History>The {dropped} oldest messages of this chat are left out "
                    f"to fit the context window.{recall}</History>\n"
                )
            for msg in kept_history:
                role = Role.USER if msg.get("role") == "user" else Role.ASSISTANT
                hist_atts = (
                    await load_attached_images(msg.get("meta"))
                    if role == Role.USER and supports_vision else []
                )
                messages.append(LLMMessage(
                    role=role,
                    content=msg.get("content", ""),
                    image_bytes=hist_atts[0]["bytes"] if hist_atts else None,
                    image_mime=hist_atts[0]["mime_type"] if hist_atts else None,
                    attachments=hist_atts,
                ))

        current_img_atts = list(image_attachments or [])
        if not current_img_atts and image_bytes is not None:
            current_img_atts = [{"bytes": image_bytes, "mime_type": image_mime or "image/png"}]
        self.turn.img_atts = current_img_atts

        # Append current user prompt, with this turn's context in front (model-facing only)
        messages.append(LLMMessage(
            role=Role.USER,
            content=f"{turn_context.strip()}\n\n{user_prompt}" if turn_context.strip() else user_prompt,
            image_bytes=current_img_atts[0]["bytes"] if current_img_atts else None,
            image_mime=current_img_atts[0]["mime_type"] if current_img_atts else None,
            attachments=current_img_atts,
        ))

        self.turn.system_instruction = system_instruction
        self.turn.messages = messages
        self.turn.tool_index = tool_index
        self.turn.supports_tools = supports_tools
        self.turn.usage.context_window = model_context_window

    async def _lookup(self, lookup_query, executor, finish_reply):
        turn_executed_tools = self.turn.tools
        messages = self.turn.messages
        lookup_args = {"query": lookup_query, "num_results": 3}
        lookup_started = time.perf_counter()
        yield {'type': 'tool_start', 'tool': 'search_web', 'args': lookup_args}
        status = "SUCCESS"
        try:
            definition = tool_registry.get_definition("search_web")
            if definition is None:
                raise ValueError("Web search unavailable")
            lookup_results = await executor.invoke(definition, lookup_args)
        except asyncio.TimeoutError:
            status = "TIMEOUT"
            lookup_results = [{"error": "Web search timed out."}]
        except Exception:
            logger.exception("Simple web search failed")
            status = "FAILED"
            lookup_results = [{"error": "Web search is unavailable for this turn."}]
        if status == "SUCCESS" and any(result.get("error") for result in lookup_results):
            status = "FAILED"
        engine = lookup_results[0].get("engine") if lookup_results else None
        duration_ms = round((time.perf_counter() - lookup_started) * 1000, 1)
        tool_failed = status != "SUCCESS"
        turn_executed_tools.append({
            "name": "search_web", "tool": "search_web", "engine": engine, "args": lookup_args,
            "result": lookup_results, "duration_ms": duration_ms,
            "status": "error" if tool_failed else "success",
        })
        await executor.record_tool_audit("search_web", lookup_args, lookup_results, status, lookup_started)
        yield {'type': 'tool_end', 'tool': 'search_web', 'engine': engine, 'result': lookup_results, 'duration_ms': duration_ms, 'error': tool_failed}
        hits = [result for result in lookup_results if result.get("url") or result.get("direct_answer")]
        if not hits:
            text = (
                "Web search is unavailable right now."
                if tool_failed else "I couldn't find any results for that search."
            )
            if tool_failed and self.turn_persistence.regenerate_message_id:
                # Failed regenerations leave the saved answer available.
                self.turn.phase = Phase.SUPERSEDED
                yield {'type': 'error', 'message': text, 'code': 'tool_failed', 'retryable': True, 'request_id': self.request_id}
                return
            self.turn.text.append(text)
            yield {'type': 'token', 'text': text}
            yield await finish_reply()
            return
        evidence_rows = search_results_for_model(hits[:3])
        for hit in evidence_rows:
            if hit.get("title"):
                hit["title"] = hit["title"][:160]
            if len(hit.get("url") or "") > 1024:
                del hit["url"]
        evidence = json.dumps(evidence_rows, ensure_ascii=False)
        messages[-1].content += f"\n\n<WebEvidence>\n{evidence}\n</WebEvidence>"

    async def _run_turn(
        self,
        user_prompt: str,
        chat_history: List[Dict[str, Any]] = None,
        image_bytes: Optional[bytes] = None,
        image_mime: Optional[str] = None,
        image_attachments: Optional[List[Dict[str, Any]]] = None,
        image_attachment_meta: Optional[Dict[str, Any]] = None,
        image_attachment_metas: Optional[List[Dict[str, Any]]] = None,
        user_message_already_persisted: bool = False,
        undo_on_stop: bool = True,
    ) -> AsyncGenerator[StreamEvent, None]:
        self.loop_limiter.reset()
        # 1. Resolve scope before deciding whether this is a self-contained public lookup.
        scope_ctx = await self._fetch_space_and_session_context()
        space_sources = scope_ctx.get("space_sources") or []
        has_kb_docs = bool(scope_ctx["space_files"] or scope_ctx["session_files"] or space_sources)
        has_github_repos = any(
            s.get("kind") == "github_repo" and s.get("status") != "disconnected"
            for s in space_sources
        )
        always_search_kb = bool(scope_ctx.get("always_search_kb", True))
        strict_kb_only = bool(scope_ctx.get("strict_kb_only", False))
        is_guest = self.user_id is None
        lookup_query = None
        if (
            not is_guest and not self.space_id and not has_kb_docs and not strict_kb_only
            and not (image_bytes or image_attachments or image_attachment_meta or image_attachment_metas)
            and self.loop_limiter.max_turns > 0
        ):
            lookup_query = simple_web_query(user_prompt)

        self.turn.memory_prompt = user_prompt
        if lookup_query:
            mem_ctx = {"memory_enabled": False}
        elif self.space_id:
            mem_ctx = await self._build_memory_context(user_prompt)
        else:
            mem_ctx = await self._build_memory_context()
        self.turn.mem_ctx = mem_ctx
        memory_block = memory_context(mem_ctx, bool(self.space_id))
        yield {'type': 'init', 'model': self.provider.model_id}
        if mem_ctx["references"]:
            yield {'type': 'memory_context', 'memories': mem_ctx['references']}

        self.turn.lookup_query = lookup_query
        if not is_guest and has_kb_docs and always_search_kb and not self._is_trivial_chitchat(user_prompt):
            async for event in self._prefetch(user_prompt, chat_history, scope_ctx, strict_kb_only):
                yield event
        mode = "guest" if is_guest else "normal"
        system_instruction, turn_context = build_prompts(
            mode=mode, space_block=space_context(scope_ctx, has_github_repos), memory_block=memory_block,
            mem_ctx=mem_ctx, in_space=bool(self.space_id), client_timezone=self.client_timezone,
            user_prompt=user_prompt, prefetched_passages_block=self.turn.passages, lookup_query=lookup_query,
        )

        async for event in self._prepare_messages(
            user_prompt, chat_history, image_bytes, image_mime, image_attachments,
            mode, system_instruction, turn_context,
        ):
            yield event

        executor = ToolExecutor(self.turn, self.loop_limiter, self.user_id, self.session_id,
                                self.space_id, self.prompt_id, has_kb_docs, has_github_repos, strict_kb_only)

        async def finish_reply(reason=None):
            return await self._finish_reply(user_prompt, user_message_already_persisted,
                                            image_attachment_metas, image_attachment_meta, reason)

        if lookup_query:
            async for event in self._lookup(lookup_query, executor, finish_reply):
                yield event
            if self.turn.phase is not Phase.ACTIVE:
                return
        async for event in self._generate(executor, finish_reply, undo_on_stop and user_message_already_persisted):
            yield event

    async def _generate(self, executor: ToolExecutor, finish_reply, discard_on_failure: bool):
        messages = self.turn.messages
        system_instruction = self.turn.system_instruction
        full_text = self.turn.text
        lookup_query = self.turn.lookup_query
        available_tools = executor.declarations()
        while True:
            function_calls: List[Dict[str, Any]] = []
            pre_announced_ids: set[str] = set()
            last_svg_frames: Dict[str, str] = {}
            text_accumulator: List[str] = []
            history_filter = ToolHistoryOutputFilter()
            round_text_start = len(full_text)
            stream_failed = False
            loop_cut: Optional[int] = None
            finish_reason: Optional[str] = None
            reported_usage = None
            observed_output_chars = 0
            chars_since_loop_check = 0
            tools_left = 0 if lookup_query else self.loop_limiter.max_turns - self.loop_limiter.current_turn
            # Visual output is a bounded response segment, not a side-effect tool:
            # keep offering it after the action-tool budget has been used.
            round_tools = [tool for tool in (available_tools or []) if tools_left > 0] or None
            self.turn.usage.context_tokens = None
            self.turn.usage.context_estimated = False

            llm_stream = self.provider.stream_chat(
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
                    if self.turn.reasoning_started is not None and self.turn.reasoning_ended is None:
                        self.turn.reasoning_ended = time.perf_counter()
                    full_text.append(text)
                    yield {'type': 'token', 'text': text}
                    chars_since_loop_check += len(text)
                    if chars_since_loop_check >= 400:
                        chars_since_loop_check = 0
                        loop_cut = find_loop("".join(text_accumulator))
                        if loop_cut is not None:
                            break
                elif chunk.type == LLMChunkType.REASONING and chunk.text:
                    if self.turn.reasoning_started is None:
                        self.turn.reasoning_started = time.perf_counter()
                    self.turn.reasoning_ended = None
                    self.turn.reasoning.append(chunk.text)
                    observed_output_chars += len(chunk.text)
                    yield {'type': 'reasoning', 'text': chunk.text}
                elif chunk.type == LLMChunkType.TOOL_START and chunk.tool_call:
                    if self.turn.reasoning_started is not None and self.turn.reasoning_ended is None:
                        self.turn.reasoning_ended = time.perf_counter()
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
                    if self.turn.reasoning_started is not None and self.turn.reasoning_ended is None:
                        self.turn.reasoning_ended = time.perf_counter()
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
                    err_payload = {
                        "type": "error",
                        "message": chunk.error if chunk.error_code else f"LLM Generation Error: {chunk.error}",
                        "code": chunk.error_code or "stream_error",
                        "retryable": True if chunk.retryable is None else chunk.retryable,
                        "request_id": self.request_id,
                    }
                    yield err_payload
                    stream_failed = True
                    break

            if not stream_failed and loop_cut is None:
                tail = history_filter.finish()
                if tail:
                    text_accumulator.append(tail)
                    full_text.append(tail)
                    yield {'type': 'token', 'text': tail}

            if reported_usage is not None or not stream_failed:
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
                call_in = int(reported_usage.get("input_tokens") or 0)
                call_out = int(reported_usage.get("output_tokens") or 0)
                self.turn.usage.context_tokens = int(reported_usage.get("total_tokens") or (call_in + call_out))
                self.turn.usage.context_estimated = bool(reported_usage.get("estimated"))
                self.turn.usage.input_tokens += call_in
                self.turn.usage.output_tokens += call_out
                self.turn.usage.cached_tokens += int(reported_usage.get("cached_tokens") or 0)
                self.turn.usage.total_tokens += self.turn.usage.context_tokens
                self.turn.usage.llm_calls += 1
                self.turn.usage.estimated = self.turn.usage.estimated or self.turn.usage.context_estimated
                yield {'type': 'usage', 'usage': self.turn.usage.snapshot()}

            recovery_note = ""
            if not stream_failed and loop_cut is None and function_calls:
                batch = executor.validate_batch(function_calls, round_tools, tools_left, self.provider.model_id)
                function_calls = batch.calls
                recovery_note = batch.recovery
                if batch.error:
                    yield {"type": "error", "message": batch.message, "code": batch.error,
                           "retryable": False, "request_id": self.request_id}
                    stream_failed = True

            if stream_failed:
                await llm_stream.aclose()
                if discard_on_failure:
                    await self.turn_persistence.discard_unanswered_prompt()
                self.turn.phase = Phase.DISCARDED
                break

            if loop_cut is not None:
                # The model is repeating itself: stop it, keep the text up to where
                # the loop starts, and save the reply marked as cut off.
                await llm_stream.aclose()
                final_round_text = "".join(text_accumulator)[:loop_cut]
                prefix = "".join(full_text[:round_text_start])
                final_text = prefix + final_round_text
                full_text[:] = [final_text]
                yield {'type': 'replace_text', 'text': final_text}
                yield await finish_reply("repetition")
                break

            assistant_text = "".join(text_accumulator)
            if assistant_text or function_calls:
                messages.append(LLMMessage(role=Role.ASSISTANT, content=assistant_text, tool_calls=function_calls))

            # If no function calls requested, this turn is completed
            if not function_calls and not recovery_note:
                yield await finish_reply("length" if finish_reason == "length" else None)
                break

            async for event in executor.execute(function_calls, pre_announced_ids):
                yield event
            if executor.search_unavailable:
                available_tools = [tool for tool in available_tools if tool.name != "search_web"]

            if recovery_note:
                # Keep rejected names out of provider history. A tool response would require replaying them.
                messages.append(LLMMessage(role=Role.USER, content=recovery_note))
