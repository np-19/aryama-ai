"""Tool availability, execution context, and provider-facing observations."""
import asyncio
import json
import logging
import time
from dataclasses import dataclass, field
from typing import Any, Dict

from app.core.jobs import enqueue_memory_task
from app.db.database import AsyncSessionLocal
from app.orchestrator.audit import AuditLogger
from app.orchestrator.loop_limiter import LoopLimiter
from app.orchestrator.permissions import ParameterSanitizer
from app.orchestrator.registry import tool_registry, ToolDefinition, ToolScope
from app.orchestrator.timeout_guard import TimeoutSentinel
from app.orchestrator.turn_state import TurnState
from app.providers import LLMMessage, LLMToolDeclaration, Role
from app.tools.web_search import SEARCH_UNAVAILABLE, search_results_for_model, web_request_key
from app.tools.ui_tool import ui_tool_result_for_model

logger = logging.getLogger(__name__)


@dataclass
class ToolBatch:
    calls: list[dict] = field(default_factory=list)
    recovery: str = ""
    error: str | None = None
    message: str = ""


@dataclass
class ToolExecutor:
    turn: TurnState
    loop_limiter: LoopLimiter
    user_id: str | None
    session_id: str
    space_id: str | None
    prompt_id: str | None
    has_documents: bool
    has_github: bool
    strict_kb: bool
    completed_web_requests: set = field(default_factory=set)
    loaded_ui_specs: set[str] = field(default_factory=set)
    search_unavailable: bool = False
    recovery_attempted: bool = False

    @staticmethod
    def _spec_tier(call: dict) -> str:
        if call["name"] == "get_ui_spec" and isinstance(call["args"], dict):
            return str(call["args"].get("tier") or "")
        return ""

    def validate_batch(self, calls: list[dict], offered, tools_left: int, model: str) -> ToolBatch:
        # Count each first spec lookup once per tier, including within parallel batches.
        seen = self.loaded_ui_specs.copy()
        cost = 0
        for call in calls:
            tier = self._spec_tier(call)
            if tier and tier not in seen:
                seen.add(tier)
            else:
                cost += 1
        if cost > tools_left:
            return ToolBatch(error="tool_limit", message="This reply reached the tool limit and could not finish.")

        names = {tool.name for tool in offered or []}
        accepted = []
        for call in calls:
            name = call["name"]
            if isinstance(name, str) and name in names and isinstance(call["args"], dict):
                accepted.append(call)
            else:
                self.loop_limiter.increment()
                logger.warning("Rejected unavailable or malformed tool request from %s", model)
        if len(accepted) == len(calls):
            return ToolBatch(calls=accepted)
        if self.recovery_attempted:
            return ToolBatch(error="invalid_tool", message="The model requested an invalid or unavailable tool again.")
        self.recovery_attempted = True
        # A signature may cover the whole batch. Never replay only part of it.
        if any(call.get("gemini_thought_signature") for call in calls):
            accepted = []
        return ToolBatch(calls=accepted, recovery=(
            "A tool request used an invalid or unavailable tool or arguments. "
            "Use only the tools offered for this reply or answer with the available information."
        ))

    def allowed(self, scope: ToolScope) -> bool:
        memory = self.turn.mem_ctx
        enabled = bool(memory.get("memory_enabled"))
        match scope:
            case "documents":
                return self.has_documents or bool(self.space_id)
            case "github":
                return self.has_github
            case "web":
                return not self.strict_kb
            case "memory":
                return enabled
            case "history":
                return enabled and memory.get("allow_history", True)
            case "progress":
                return enabled and bool(self.space_id)
            case "results":
                return bool(self.turn.tool_index)
            case "public" | "ui":
                return True
        return False

    def declarations(self) -> list[LLMToolDeclaration]:
        if not self.turn.supports_tools or self.turn.lookup_query:
            return []
        return [
            LLMToolDeclaration(name=tool.name, description=tool.description, parameters=tool.parameters_schema)
            for tool in tool_registry.definitions(for_guest=self.user_id is None)
            if self.allowed(tool.scope)
        ]

    async def invoke(self, definition: ToolDefinition, args: dict):
        name = definition.name
        scope = definition.scope
        if not self.allowed(scope):
            raise ValueError("Tool unavailable for this chat")
        ParameterSanitizer.sanitize(name, args, is_guest=self.user_id is None)
        kwargs = args.copy()

        async def run():
            return await TimeoutSentinel.execute_with_timeout(
                tool_registry.get_tool(name), timeout_seconds=definition.timeout_seconds, **kwargs
            )

        if scope == "results":
            kwargs["tool_index"] = self.turn.tool_index
        if scope == "ui" and self.session_id:
            kwargs["session_id"] = self.session_id
        if scope not in {"documents", "github", "memory", "history", "progress"}:
            return await run()

        if scope in {"memory", "history"}:
            memory = self.turn.mem_ctx
            kwargs.update(prompt_id=self.prompt_id, space_only=memory.get("space_only", False),
                          allow_learning=memory.get("allow_learning", True),
                          allow_share=memory.get("allow_share", False), source_message=self.turn.memory_prompt)
        async with AsyncSessionLocal() as db:
            kwargs.update(db=db, user_id=self.user_id, session_id=self.session_id, space_id=self.space_id)
            result = await run()
            await db.commit()
        if name == "remember_fact" and result.get("status") == "PENDING":
            await enqueue_memory_task("reconcile_memory", {
                "memory_id": result["memory_id"], "user_id": str(self.user_id),
            })
        return result

    async def record_tool_audit(
        self, name: str, args: Dict[str, Any], result: Any, status: str, started: float,
    ) -> None:
        if not self.user_id:
            return
        try:
            async with AsyncSessionLocal() as db:
                await AuditLogger.log_call(
                    db=db, session_id=self.session_id, tool_name=name, input_args=args,
                    output_payload=result, status=status, start_time=started,
                )
                await db.commit()
        except Exception:
            logger.exception("Could not record tool call %s", name)

    async def execute(self, function_calls: list[dict], pre_announced_ids: set[str]):
        messages = self.turn.messages
        for call in function_calls:
            tool_name = call["name"]
            tool_args = call["args"]
            call_id = call["id"]

            # First UI spec lookup per tier is free; duplicate lookups count against the loop budget.
            spec_tier = self._spec_tier(call)
            if spec_tier and spec_tier not in self.loaded_ui_specs:
                self.loaded_ui_specs.add(spec_tier)
            else:
                self.loop_limiter.increment()
            tool_start_t = time.perf_counter()
            status = "SUCCESS"
            request_key = None
            try:
                request_key = web_request_key(tool_name, tool_args)
                if tool_name == "search_web" and self.search_unavailable:
                    messages.append(LLMMessage(
                        role=Role.TOOL,
                        name=tool_name,
                        tool_call_id=call_id,
                        content=json.dumps({"error": "Web search is unavailable for this turn."}),
                    ))
                    continue
                if request_key is not None and request_key in self.completed_web_requests:
                    messages.append(LLMMessage(
                        role=Role.TOOL,
                        name=tool_name,
                        tool_call_id=call_id,
                        content="Already retrieved in this turn. Use the earlier result.",
                    ))
                    continue

                # 3. Yield tool_start event to UI (skip if already pre-announced during argument streaming)
                if call_id not in pre_announced_ids:
                    yield {'type': 'tool_start', 'tool': tool_name, 'args': tool_args}

                definition = tool_registry.get_definition(tool_name)
                if definition is None:
                    raise ValueError("Unknown tool")
                observation = await self.invoke(definition, tool_args)
            except asyncio.TimeoutError:
                status = "TIMEOUT"
                observation = {"error": f"Tool execution timed out after {definition.timeout_seconds} seconds."}
            except Exception as e:
                status = "FAILED"
                observation = {"error": f"Tool failed: {str(e)}"}

            duration_ms = round((time.perf_counter() - tool_start_t) * 1000, 1)
            result_head = observation[0] if isinstance(observation, list) and observation else observation
            engine = result_head.get("engine") if isinstance(result_head, dict) else None
            result_code = result_head.get("code") if isinstance(result_head, dict) else None
            if tool_name == "search_web" and (result_code == SEARCH_UNAVAILABLE or status == "TIMEOUT"):
                self.search_unavailable = True
            if status == "SUCCESS" and isinstance(result_head, dict) and "error" in result_head:
                status = "FAILED"
            tool_has_error = status != "SUCCESS"
            if request_key is not None and not tool_has_error:
                self.completed_web_requests.add(request_key)

            await self.record_tool_audit(tool_name, tool_args, observation, status, tool_start_t)

            if isinstance(observation, dict) and "images" in observation:
                for img_url in observation["images"]:
                    self.turn.images.append(img_url)
                    yield {'type': 'artifact', 'artifact_type': 'image', 'url': img_url}

            self.turn.tools.append({
                "name": tool_name,
                "tool": tool_name,
                "engine": engine,
                "args": tool_args,
                "result": observation,
                "duration_ms": duration_ms,
                "status": "error" if tool_has_error else "success"
            })
            yield {'type': 'tool_end', 'tool': tool_name, 'engine': engine, 'result': observation, 'duration_ms': duration_ms, 'error': tool_has_error}
            if tool_name in ["remember_fact", "forget_fact"] and not tool_has_error:
                yield {'type': 'memory_updated', 'tool': tool_name, 'result': observation}
            elif tool_name == "update_space_progress" and not tool_has_error:
                yield {'type': 'space_progress_updated', 'space_id': str(self.space_id), 'result': observation}

            # Append tool observation to conversation for next model step
            model_result = observation
            if tool_name == "search_web" and isinstance(observation, list):
                model_result = search_results_for_model(observation)
            elif tool_name in ("render_inline_ui", "manage_artifact"):
                model_result = ui_tool_result_for_model(tool_name, observation)
            obs_content = json.dumps(model_result, ensure_ascii=False) if not isinstance(model_result, str) else model_result
            messages.append(LLMMessage(
                role=Role.TOOL,
                name=tool_name,
                tool_call_id=call_id,
                content=obs_content
            ))
