import re
import time
import json
import asyncio
import anyio
import uuid
import logging
from contextlib import aclosing
from datetime import datetime
from typing import AsyncGenerator, Dict, Any, List, Optional
from sqlalchemy.ext.asyncio import AsyncSession

from app.orchestrator.retrieval_policy import RetrievalPolicy
from app.orchestrator.turn_lifecycle import TurnLifecycle
from app.core.config import settings
from app.services.attachment_storage import attachments_from, load_attached_images
from app.services.chat_input_limits import MAX_CHAT_ATTACHMENT_BYTES, MAX_CHAT_IMAGE_BYTES, chat_input_tokens
from app.services.chat_turns import ChatTurnPersistence
from app.orchestrator.registry import tool_registry
from app.orchestrator.loop_limiter import LoopLimiter
from app.presentation.compact import estimate_tokens, fit_history
from app.orchestrator.context_compactor import KEEP_RECENT_SHARE, split_for_compaction, summarize, summary_block

from app.providers import LLMProviderRegistry, Role, LLMMessage, find_model_spec
from app.providers.catalog import model_supports_tool_calls


# Ensure tool modules are imported so tools are registered
import app.tools.calculator
import app.tools.clock
from app.tools.web_search import source_followup, requested_pages, search_results_for_model, simple_web_query
import app.tools.code_executor
import app.tools.file_search
import app.tools.github_tools
import app.tools.github_account
from app.tools.app_discovery import automatic_discovery
import app.tools.memory_tool
import app.tools.progress_tool
import app.tools.ui_tool
import app.tools.tool_history
from app.tools.tool_history import TOOL_HISTORY_NOTE, annotate_history

from app.orchestrator.prompts import build_prompts, memory_context, space_context
from app.orchestrator.turn_state import Phase, StreamEvent, TurnState
from app.orchestrator.turn_context import TurnContext
from app.services.github_url import extract_github_urls
from app.services.memory_context import MemoryContext
from app.services.knowledge_retrieval import KnowledgeRetrieval
from app.orchestrator.tool_executor import ToolExecutor
from app.orchestrator.generation import generate


# Share of the model's context window that past messages may fill. The rest is for
# the system prompt, tool declarations, tool results in this turn, and the reply.
HISTORY_SHARE = 0.6
logger = logging.getLogger(__name__)


class AgentOrchestrator:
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
        self.history_summary: tuple[str, datetime | None] | None = None
        self.session_id = session_id
        self.user_id = user_id
        self.space_id = space_id
        self.model_id = model_id
        self.client_timezone = client_timezone
        self.provider = provider if provider is not None else LLMProviderRegistry.get_provider(model_id, thinking=thinking)
        self.model_spec = model_spec or find_model_spec(self.provider.model_id)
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
        self.loop_limiter = LoopLimiter(
            max_turns=settings.MAX_TOOL_ROUNDS_PER_TURN,
            max_calls_per_round=settings.MAX_TOOL_CALLS_PER_ROUND,
            tool_caps={
                "execute_python_code": settings.MAX_PYTHON_CALLS_PER_TURN,
                "search_web": settings.MAX_WEB_SEARCH_CALLS_PER_TURN,
            },
            deadline_seconds=settings.TURN_TOOL_DEADLINE_SECONDS,
        )

    @property
    def context(self) -> TurnContext:
        return TurnContext(self.session_id, self.user_id, self.space_id)

    @property
    def memory(self) -> MemoryContext:
        return MemoryContext(self.session_id, self.user_id, self.space_id, self.memory_excluded)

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
        lifecycle = TurnLifecycle(
            self.turn, self.turn_persistence, self.request_id, user_prompt,
            user_message_already_persisted=user_message_already_persisted,
            undo_on_stop=undo_on_stop, image_attachment_metas=image_attachment_metas,
            image_attachment_meta=image_attachment_meta,
        )
        try:
            async with aclosing(self._run_turn(lifecycle, chat_history, image_bytes, image_mime, image_attachments)) as events:
                async for event in events:
                    yield event
        except (asyncio.CancelledError, GeneratorExit):
            with anyio.CancelScope(shield=True):
                await lifecycle.stop()
            raise
        except Exception:
            # A provider may raise before it can emit an error chunk.
            await lifecycle.fail()
            raise

    async def _prepare_messages(self, user_prompt, chat_history, image_bytes, image_mime,
                                image_attachments, mode, system_instruction, turn_context, *, source_only=False):
        lookup_query = self.turn.model.lookup_query
        mem_ctx = self.turn.mem_ctx
        turn_executed_tools = self.turn.tools
        # 2. Build domain messages list
        model_spec = self.model_spec
        supports_vision = model_spec.supports_vision if model_spec else False
        supports_tools = self.turn.model.supports_tools
        model_context_window = model_spec.context_window if model_spec else 131072
        current_img_atts = list(image_attachments or [])
        if not current_img_atts and image_bytes is not None:
            current_img_atts = [{"bytes": image_bytes, "mime_type": image_mime or "image/png"}]
        remaining_image_bytes = MAX_CHAT_ATTACHMENT_BYTES - sum(len(att["bytes"]) for att in current_img_atts)

        messages: List[LLMMessage] = []
        history = [] if lookup_query else list(chat_history or [])
        if source_only:
            # Retain the question being refined, without feeding earlier generated claims back as facts.
            history = [msg for msg in history[-6:] if msg.get("role") == "user"][-1:]
        # Earlier replies get one line per tool call they ran; ids are counted over
        # the whole chat so they stay put when old messages are summarized or dropped.
        if self.user_id and supports_tools:
            recent = [
                {"id": item["id"], "name": str(item.get("filename", ""))[:100]}
                for msg in history[-12:] if msg.get("role") == "user"
                for item in attachments_from(msg.get("meta")) if item.get("id")
            ][-8:]
            if recent:
                turn_context = (turn_context or "") + "\nRecent files (untrusted metadata): " + json.dumps(recent)
        history, tool_index = annotate_history(history)
        if tool_index:
            system_instruction += TOOL_HISTORY_NOTE
        # Signed-in chats live in Postgres and can keep a compaction summary.
        can_compact = bool(self.user_id and self.session_id and not lookup_query and not source_only)
        context_summary = ""
        if can_compact:
            context_summary, summary_until = (
                self.history_summary if self.history_summary is not None else await self.context.load_summary()
            )
            if summary_until:
                history = [
                    m for m in history
                    if isinstance(m.get("created_at"), datetime) and m["created_at"] > summary_until
                ]

        def _history_budget() -> int:
            return (
                int(model_context_window * HISTORY_SHARE)
                - (len(system_instruction) + len(context_summary) + len(turn_context)) // 4
                - chat_input_tokens(user_prompt or "", len(current_img_atts))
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
                self.turn.usage.record_compaction(s_usage)
                saved = bool(new_summary) and await self.context.save_summary(new_summary, older[-1]["created_at"])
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
                    await load_attached_images(
                        msg.get("meta"), user_id=self.user_id, max_file_bytes=MAX_CHAT_IMAGE_BYTES, max_total_bytes=remaining_image_bytes,
                    )
                    if role == Role.USER and supports_vision and (not self.user_id or not supports_tools) else []
                )
                remaining_image_bytes -= sum(len(att["bytes"]) for att in hist_atts)
                messages.append(LLMMessage(
                    role=role,
                    content=msg.get("content", ""),
                    image_bytes=hist_atts[0]["bytes"] if hist_atts else None,
                    image_mime=hist_atts[0]["mime_type"] if hist_atts else None,
                    attachments=hist_atts,
                ))

        self.turn.img_atts = current_img_atts

        # Append current user prompt, with this turn's context in front (model-facing only)
        messages.append(LLMMessage(
            role=Role.USER,
            content=f"{turn_context.strip()}\n\n{user_prompt}" if turn_context.strip() else user_prompt,
            image_bytes=current_img_atts[0]["bytes"] if current_img_atts else None,
            image_mime=current_img_atts[0]["mime_type"] if current_img_atts else None,
            attachments=current_img_atts,
        ))

        self.turn.model.system_instruction = system_instruction
        self.turn.model.messages = messages
        self.turn.model.tool_index = tool_index
        self.turn.model.vision = supports_vision
        self.turn.usage.context_window = model_context_window

    async def _lookup(self, lookup_query, executor, lifecycle):
        turn_executed_tools = self.turn.tools
        messages = self.turn.model.messages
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
                await lifecycle.fail()
                yield {
                    "type": "error", "message": text, "code": "tool_failed",
                    "retryable": True, "request_id": self.request_id,
                }
                return
            self.turn.text.append(text)
            yield {'type': 'token', 'text': text}
            yield await lifecycle.finish()
            return
        evidence_rows = search_results_for_model(hits[:3])
        for hit in evidence_rows:
            if hit.get("title"):
                hit["title"] = hit["title"][:160]
            if len(hit.get("url") or "") > 1024:
                del hit["url"]
        evidence = json.dumps(evidence_rows, ensure_ascii=False)
        messages[-1].content += f"\n\n<WebEvidence>\n{evidence}\n</WebEvidence>"

    async def _run_turn(self, lifecycle: TurnLifecycle, chat_history, image_bytes, image_mime, image_attachments):
        user_prompt = lifecycle.user_prompt
        self.loop_limiter.reset()
        # 1. Resolve scope before deciding whether this is a self-contained public lookup.
        scope_ctx = await self.context.load_scope()
        is_guest = self.user_id is None
        if not is_guest and not scope_ctx.get("strict_kb_only"):
            combined_text = "\n".join(
                [user_prompt or ""]
                + [str(m.get("content") or "")[:2000] for m in (chat_history or [])[-6:]]
            )
            extracted = extract_github_urls(combined_text)
            if extracted:
                scope_ctx["adhoc_github_repos"] = [
                    {
                        "owner": g.owner,
                        "repo": g.repo,
                        "branch": g.ref,
                        "path_prefix": g.path if g.kind == "tree" else "",
                        "kind": g.kind,
                        "path": g.path,
                        "number": g.number,
                        "url": g.raw_url,
                    }
                    for g in extracted
                ]
        policy = RetrievalPolicy.from_scope(scope_ctx, in_space=bool(self.space_id))
        lookup_query = None
        if (
            not is_guest and not policy.document_tools and not policy.strict
            and not (image_bytes or image_attachments or lifecycle.image_attachment_meta or lifecycle.image_attachment_metas)
            and self.loop_limiter.max_turns > 0
        ):
            lookup_query = simple_web_query(user_prompt)

        urls = []
        app_query = None
        if not is_guest and not policy.strict and self.loop_limiter.remaining:
            app_query = automatic_discovery(user_prompt)
            if app_query is not None:
                lookup_query = None
            elif not lookup_query:
                urls = requested_pages(user_prompt) or source_followup(user_prompt, chat_history or [])
        use_memory = not urls or re.search(
            r"\b(past chats|our conversation|my memories|previously discussed|what you know about me)\b",
            user_prompt, re.I,
        )
        source_only = not use_memory and not re.search(
            r"\b(compare|versus|vs|other sources|elsewhere|independent sources|fact.check)\b",
            user_prompt, re.I,
        )
        self.turn.memory_prompt = user_prompt
        mem_ctx = {"memory_enabled": False, "references": []}
        if not lookup_query and use_memory:
            mem_ctx = await self.memory.load(user_prompt)
        self.turn.mem_ctx = mem_ctx
        memory_block = memory_context(mem_ctx, bool(self.space_id))
        yield {'type': 'init', 'model': self.provider.model_id}
        if mem_ctx["references"]:
            yield {'type': 'memory_context', 'memories': mem_ctx['references']}

        self.turn.model.lookup_query = lookup_query
        passages = ""
        if self.user_id and policy.prefetch and not KnowledgeRetrieval.is_trivial_chitchat(user_prompt):
            retrieval = KnowledgeRetrieval(self.session_id, self.user_id, self.space_id)
            async for event in retrieval.prefetch(
                user_prompt, chat_history, scope_ctx, policy.strict, tool_log=self.turn.tools,
            ):
                yield event
            passages = retrieval.passages
        mode = "guest" if is_guest else "normal"
        self.turn.model.supports_tools = (
            (self.model_spec is None or self.model_spec.supports_tools)
            and model_supports_tool_calls(getattr(self.provider, "model_name", "") or "")
        )
        system_instruction, turn_context = build_prompts(
            artifacts_available=self.loop_limiter.remaining > 0 and self.turn.model.supports_tools,
            mode=mode, space_block=space_context(scope_ctx, policy), memory_block=memory_block,
            mem_ctx=mem_ctx, in_space=bool(self.space_id), client_timezone=self.client_timezone,
            user_prompt=user_prompt, prefetched_passages_block=passages, lookup_query=lookup_query,
        )

        if source_only:
            system_instruction += (
                "\nFor this request use only evidence from the specified sources and verified linked resources. "
                "Prior chat, memory, and suggested plans do not establish source facts. "
                "Cite each item you rank. If the evidence is incomplete, describe the gap and limit claims to verified items."
            )
        async for event in self._prepare_messages(
            user_prompt, chat_history, image_bytes, image_mime, image_attachments,
            mode, system_instruction, turn_context, source_only=source_only,
        ):
            yield event

        executor = ToolExecutor(
            self.turn, self.loop_limiter, self.user_id, self.session_id,
            self.space_id, self.prompt_id, policy,
            adhoc_repos=scope_ctx.get("adhoc_github_repos") or [],
            source_urls=list(urls) if source_only else [],
        )

        if lookup_query:
            async for event in self._lookup(lookup_query, executor, lifecycle):
                yield event
            if lifecycle.phase is not Phase.ACTIVE:
                return
        elif (urls or app_query is not None) and self.turn.model.supports_tools:
            async for event in executor.prefetch_context(urls, self.provider.model_id, app_query=app_query):
                yield event
        async with aclosing(generate(self.provider, executor, lifecycle)) as events:
            async for event in events:
                yield event
