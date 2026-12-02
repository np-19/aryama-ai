"""
Tool calls from earlier turns, as the model sees them.

Each turn's tool calls are saved in the reply's ``meta["tools"]``. When the
history is sent back to the model, every earlier reply starts with one short
line per call, e.g.::

    <tool_history>
    [t2.1 search_web(query="rtx 5090 price") → 5 results: RTX 5090 review; ...]
    </tool_history>

The snippet is often enough to answer a follow-up. For more, the model calls
``get_tool_result`` with the id, which reads the same saved meta, so it only
ever sees this chat's own results.

Ids are ``t<reply number>.<call number>``, counted over the whole chat, so a
reply keeps its ids from turn to turn (the prompt prefix stays cacheable).
"""

import json
from typing import Any, Dict, List, Tuple

from pydantic import BaseModel, Field

from app.orchestrator.registry import tool_registry

# Internal steps, not things the model did.
SKIP_TOOLS = {"compact_context", "get_tool_result"}
SNIPPET_CHARS = 160
ARGS_CHARS = 80
FULL_RESULT_CHARS = 8000

TOOL_HISTORY_NOTE = (
    "\nTOOL HISTORY: Earlier replies of yours start with a <tool_history> block: one line per tool you ran "
    "in that turn, as [id tool(args) → snippet]. Answer from the snippet when it is enough. Call "
    "'get_tool_result' with the id only when you need detail the snippet cuts off (exact figures, full text, "
    "the full source list). For information that may have changed, run the tool again instead. "
    "Never write a <tool_history> block yourself.\n"
)

# Dict keys worth showing first, in order.
_LEAD_KEYS = ("error", "formatted", "result", "answer", "summary", "stdout", "content", "title", "message")


def _flat(text: str) -> str:
    # One line, and no fences that compact_history or the renderer would act on.
    return " ".join(str(text).replace("```", "'''").replace("~~~", "'''").split())


def _clip(text: str, limit: int) -> str:
    text = _flat(text)
    return text if len(text) <= limit else text[: limit - 1].rstrip() + "…"


def _snippet(result: Any) -> str:
    if result is None:
        return "no output"
    if isinstance(result, str):
        return _clip(result, SNIPPET_CHARS) or "empty"
    if isinstance(result, list):
        if not result:
            return "no results"
        if len(result) == 1 and isinstance(result[0], dict) and result[0].get("error"):
            return "error: " + _clip(result[0]["error"], SNIPPET_CHARS)
        titles = [
            str(item.get("title") or item.get("name") or item.get("content") or "")
            for item in result if isinstance(item, dict)
        ]
        titles = [t for t in titles if t.strip()]
        head = f"{len(result)} result{'s' if len(result) != 1 else ''}"
        return _clip(f"{head}: " + "; ".join(titles), SNIPPET_CHARS) if titles else head
    if isinstance(result, dict):
        if result.get("error"):
            return "error: " + _clip(result["error"], SNIPPET_CHARS)
        parts = []
        for key in _LEAD_KEYS:
            if result.get(key) not in (None, "", [], {}):
                parts.append(str(result[key]))
        if result.get("images"):
            parts.append(f"{len(result['images'])} image(s)")
        if parts:
            return _clip(" | ".join(parts), SNIPPET_CHARS)
        return _clip(json.dumps(result, ensure_ascii=False, default=str), SNIPPET_CHARS)
    return _clip(str(result), SNIPPET_CHARS)


def _args(args: Any) -> str:
    if not isinstance(args, dict) or not args:
        return ""
    # Code is long and its output is what matters.
    shown = {k: ("…" if k == "code" else v) for k, v in args.items()}
    text = ", ".join(f"{k}={json.dumps(v, ensure_ascii=False, default=str)}" for k, v in shown.items())
    return _clip(text, ARGS_CHARS)


def _result_for_model(tool: Dict[str, Any]) -> Any:
    result = tool.get("result")
    # render_ui's spec is for the screen; the model only needs what it showed.
    if tool.get("name") == "render_ui" and isinstance(result, dict) and isinstance(result.get("ui_spec"), dict):
        return {"status": result.get("status", "rendered"), "summary": result.get("summary", "Rendered interactive UI.")}
    return result


def annotate_history(history: List[Dict[str, Any]]) -> Tuple[List[Dict[str, Any]], Dict[str, Dict[str, Any]]]:
    """Return (history with tool stubs on earlier replies, {id: saved tool call}).

    Messages are copied; the caller's list is not changed.
    """
    out: List[Dict[str, Any]] = []
    index: Dict[str, Dict[str, Any]] = {}
    reply_no = 0
    for msg in history:
        if msg.get("role") == "user":
            out.append(msg)
            continue
        reply_no += 1
        tools = (msg.get("meta") or {}).get("tools") or []
        lines = []
        call_no = 0
        for tool in tools:
            if not isinstance(tool, dict):
                continue
            name = tool.get("name") or tool.get("tool") or ""
            if not name or name in SKIP_TOOLS:
                continue
            call_no += 1
            tool_id = f"t{reply_no}.{call_no}"
            index[tool_id] = tool
            lines.append(f"[{tool_id} {name}({_args(tool.get('args'))}) → {_snippet(_result_for_model(tool))}]")
        if lines:
            msg = dict(msg)
            stub = "<tool_history>\n" + "\n".join(lines) + "\n</tool_history>"
            msg["content"] = f"{stub}\n{msg.get('content') or ''}"
        out.append(msg)
    return out, index


class GetToolResultInput(BaseModel):
    id: str = Field(description="Id from a <tool_history> line, e.g. t2.1.")


@tool_registry.register(
    name="get_tool_result",
    description="Full saved output of a tool you ran earlier in this chat, by its <tool_history> id.",
    parameters_model=GetToolResultInput,
    is_safe=True,
    timeout_seconds=3.0,
)
async def get_tool_result(id: str = "", tool_index: Dict[str, Dict[str, Any]] = None, **kwargs) -> Dict[str, Any]:
    index = tool_index or {}
    key = (id or "").strip().strip("[]").split()[0] if (id or "").strip() else ""
    tool = index.get(key)
    if not tool:
        known = list(index)[-15:]
        return {"error": f"No earlier tool call with id '{id}'.", "available_ids": known}
    result = _result_for_model(tool)
    text = result if isinstance(result, str) else json.dumps(result, ensure_ascii=False, default=str)
    clipped = len(text) > FULL_RESULT_CHARS
    return {
        "id": key,
        "tool": tool.get("name") or tool.get("tool"),
        "args": tool.get("args") or {},
        "status": tool.get("status"),
        "result": text[:FULL_RESULT_CHARS] + ("…" if clipped else ""),
        "truncated": clipped,
    }
