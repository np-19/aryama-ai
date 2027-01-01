"""Tool-driven 3-tier Generative UI tools with on-demand specs and small-model guardrails."""

import re
import uuid
import xml.etree.ElementTree as ET
from collections import OrderedDict
from typing import Any, Dict, Literal, Optional, Tuple
from pydantic import BaseModel, Field

from app.orchestrator.registry import tool_registry
from app.presentation.ui_specs import SPECS

MAX_SESSIONS_CACHED = 256
MAX_RETRIES_PER_TIER = 2
MAX_OPENUI_BYTES = 32_000
MAX_SVG_BYTES = 48_000
MAX_ARTIFACT_BYTES = 120_000

class _UISessionStore:
    """Bounded LRU store for per-session UI spec reads, retry counters, and artifacts."""

    def __init__(self, max_entries: int = MAX_SESSIONS_CACHED):
        self._max_entries = max_entries
        self._spec_reads: "OrderedDict[str, set[str]]" = OrderedDict()
        self._retry_counts: "OrderedDict[Tuple[str, str], int]" = OrderedDict()
        self._artifacts: "OrderedDict[Tuple[str, str], Dict[str, Any]]" = OrderedDict()

    def _touch(self, store: OrderedDict, key: Any, value: Any) -> Any:
        store[key] = value
        store.move_to_end(key)
        while len(store) > self._max_entries:
            store.popitem(last=False)
        return value

    def has_read_spec(self, session_key: str, tier: str) -> bool:
        return tier in self._spec_reads.get(session_key, set())

    def mark_spec_read(self, session_key: str, tier: str) -> None:
        tiers = self._spec_reads.get(session_key, set())
        tiers.add(tier)
        self._touch(self._spec_reads, session_key, tiers)

    def bump_retry(self, session_key: str, tier: str) -> int:
        key = (session_key, tier)
        count = self._retry_counts.get(key, 0) + 1
        return self._touch(self._retry_counts, key, count)

    def reset_retry(self, session_key: str, tier: str) -> None:
        self._retry_counts.pop((session_key, tier), None)

    def get_artifact(self, session_key: str, artifact_id: str) -> Optional[Dict[str, Any]]:
        return self._artifacts.get((session_key, artifact_id))

    def put_artifact(self, session_key: str, artifact_id: str, record: Dict[str, Any]) -> Dict[str, Any]:
        return self._touch(self._artifacts, (session_key, artifact_id), record)

    def clear(self) -> None:
        self._spec_reads.clear()
        self._retry_counts.clear()
        self._artifacts.clear()


_ui_store = _UISessionStore(max_entries=MAX_SESSIONS_CACHED)

_FENCE_RE = re.compile(r"^\s*```[a-zA-Z0-9_-]*\s*\n([\s\S]*?)\n```\s*$")
_UNSAFE_SVG_TAG_RE = re.compile(r"<\s*(script|foreignObject|iframe|object|embed)\b", re.IGNORECASE)
_UNSAFE_SVG_ATTR_RE = re.compile(r"\b(on[a-z]+\s*=|javascript:|data:text/html)", re.IGNORECASE)
_EXTERNAL_URL_RE = re.compile(r"(?:href|xlink:href|src)\s*=\s*['\"]\s*(?:https?:|//)", re.IGNORECASE)
_OPENUI_ALLOWED = {
    "Panel", "Grid", "Tabs", "Tab", "Callout", "Text", "Metric", "Badge", "Table",
    "Code", "Diff", "Patch", "Formula", "Timeline", "Progress", "BarList", "Accordion", "TreeView",
    "FileWorkspace", "FolderTree",
    "Chart", "Diagram", "ArchitectureFlow", "Quiz", "Assessment", "Flashcards", "Steps", "Checklist",
    "Slider", "Toggle", "Select", "Input", "Segmented", "Stepper", "ActionBar", "ActionButton",
    "Action",
}


def _strip_fences(code: str) -> str:
    text = (code or "").strip()
    match = _FENCE_RE.match(text)
    return match.group(1).strip() if match else text


def _has_read_spec(session_key: str, tier: str) -> bool:
    return _ui_store.has_read_spec(session_key, tier)


def _mark_spec_read(session_key: str, tier: str) -> None:
    _ui_store.mark_spec_read(session_key, tier)


def _bump_retry(session_key: str, tier: str) -> int:
    return _ui_store.bump_retry(session_key, tier)


def _reset_retry(session_key: str, tier: str) -> None:
    _ui_store.reset_retry(session_key, tier)


def _check_balanced_delimiters(code: str) -> Optional[str]:
    stack = []
    pairs = {")": "(", "]": "[", "}": "{"}
    in_str: Optional[str] = None
    escaped = False
    for ch in code:
        if in_str:
            if escaped:
                escaped = False
            elif ch == "\\":
                escaped = True
            elif ch == in_str:
                in_str = None
            continue
        if ch in ('"', "'"):
            in_str = ch
        elif ch in "([{":
            stack.append(ch)
        elif ch in ")]}":
            if not stack or stack[-1] != pairs[ch]:
                return f"Unmatched closing '{ch}'."
            stack.pop()
    if in_str:
        return f"Unclosed string literal ({in_str})."
    if stack:
        return f"Unclosed delimiter '{stack[-1]}'."
    return None


def validate_openui(code: str) -> Tuple[Optional[str], Optional[str]]:
    """Returns (cleaned_code, error_message)."""
    cleaned = _strip_fences(code)
    if not cleaned:
        return None, "OpenUI code is empty."
    if len(cleaned) > MAX_OPENUI_BYTES:
        return None, f"OpenUI code exceeds {MAX_OPENUI_BYTES} characters."
    if re.search(r"<\s*(script|html|body|div|iframe)\b", cleaned, re.IGNORECASE):
        return None, "OpenUI code must not contain HTML tags. Use Panel, Grid, Metric, Chart, etc."
    if not re.search(r"^\s*root\s*=", cleaned, re.MULTILINE):
        return None, "OpenUI program must define `root = Panel(...)` on the first line."
    delim_err = _check_balanced_delimiters(cleaned)
    if delim_err:
        return None, f"Syntax error: {delim_err}"
    # Check capitalized component calls outside strings/comments against allowed catalog.
    # Strip string literals so text like "Note(1)" does not trigger false positives.
    no_strings = re.sub(r'"(?:\\.|[^"\\])*"|\'(?:\\.|[^\'\\])*\'', '""', cleaned)
    no_comments = re.sub(r"(?m)(//|#).*$", "", no_strings)
    called = set(re.findall(r"(?<!@)\b([A-Z][A-Za-z0-9_]*)\s*\(", no_comments))
    unknown = sorted(called - _OPENUI_ALLOWED)
    if unknown:
        allowed_list = ", ".join(sorted(_OPENUI_ALLOWED - {"Action"}))
        return None, f"Unknown component(s): {', '.join(unknown)}. Allowed: {allowed_list}."
    return cleaned, None


def validate_svg(code: str) -> Tuple[Optional[str], Optional[str]]:
    """Returns (cleaned_svg, error_message). Auto-synthesizes viewBox if width/height exist."""
    cleaned = _strip_fences(code)
    if not cleaned:
        return None, "SVG code is empty."
    if len(cleaned) > MAX_SVG_BYTES:
        return None, f"SVG exceeds {MAX_SVG_BYTES} characters."
    if _UNSAFE_SVG_TAG_RE.search(cleaned):
        return None, "SVG must not contain <script>, <foreignObject>, <iframe>, <object>, or <embed>."
    if _UNSAFE_SVG_ATTR_RE.search(cleaned):
        return None, "SVG must not contain inline event handlers (on*) or javascript: URLs."
    if _EXTERNAL_URL_RE.search(cleaned):
        return None, "SVG must not reference external http(s):// URLs."
    if re.search(r"<!(?:DOCTYPE|ENTITY)\b", cleaned, re.IGNORECASE):
        return None, "SVG must not contain DOCTYPE or ENTITY declarations."
    try:
        root = ET.fromstring(cleaned)
    except ET.ParseError as exc:
        return None, f"Invalid SVG XML: {exc}. Escape '&' as '&amp;' and close all tags."
    tag_name = root.tag.split("}")[-1].lower()
    if tag_name != "svg":
        return None, f"Root element must be <svg>, got <{tag_name}>."
    if "viewBox" not in root.attrib:
        w = re.sub(r"[^0-9.]", "", root.attrib.get("width", ""))
        h = re.sub(r"[^0-9.]", "", root.attrib.get("height", ""))
        if w and h:
            cleaned = re.sub(r"<svg\b", f'<svg viewBox="0 0 {w} {h}"', cleaned, count=1)
        else:
            return None, 'SVG <svg> root must include a viewBox attribute (e.g. viewBox="0 0 680 320").'
    return cleaned, None


def validate_widget(code: str) -> Tuple[Optional[str], Optional[str]]:
    """Returns (cleaned_widget_js, error_message)."""
    cleaned = _strip_fences(code)
    if not cleaned:
        return None, "Widget code is empty."
    if len(cleaned) > 40_000:
        return None, "Widget code exceeds 40,000 characters."
    if re.search(r"\b(fetch|XMLHttpRequest|WebSocket|importScripts)\s*\(", cleaned):
        return None, "Widget code runs offline in a sandboxed Worker and cannot call fetch/XHR/WebSocket."
    if not re.search(r"\brender\b", cleaned):
        return None, "Widget code must define a `render(state, ui)` function."
    delim_err = _check_balanced_delimiters(cleaned)
    if delim_err:
        return None, f"Syntax error: {delim_err}"
    return cleaned, None


def validate_artifact_content(tier: str, content: str) -> Tuple[Optional[str], Optional[str]]:
    cleaned = _strip_fences(content)
    if not cleaned:
        return None, "Artifact content is empty."
    if len(cleaned) > MAX_ARTIFACT_BYTES:
        return None, f"Artifact content exceeds {MAX_ARTIFACT_BYTES} characters."
    if tier == "svg":
        return validate_svg(cleaned)
    if tier == "html":
        if re.search(r"<script[^>]+src\s*=\s*['\"]\s*https?:", cleaned, re.IGNORECASE):
            return None, "External CDN <script src=...> is blocked by CSP. Write self-contained vanilla JS."
    return cleaned, None


def _slugify(title: str) -> str:
    slug = re.sub(r"[^a-z0-9]+", "-", (title or "artifact").lower()).strip("-")
    return (slug[:40] or "artifact") + "-" + uuid.uuid4().hex[:6]


def _failure_response(session_key: str, tier: str, error: str) -> Dict[str, Any]:
    retries = _bump_retry(session_key, tier)
    if retries > MAX_RETRIES_PER_TIER:
        return {
            "ok": False,
            "error": error,
            "fallback": "Maximum UI retries reached for this turn. Present the answer clearly in ordinary Markdown instead.",
        }
    resp: Dict[str, Any] = {"ok": False, "error": error}
    if not _has_read_spec(session_key, tier) and tier in SPECS:
        _mark_spec_read(session_key, tier)
        resp["spec"] = SPECS[tier]
        resp["hint"] = "Review the spec above and retry once with valid syntax."
    return resp


class GetUISpecInput(BaseModel):
    tier: Literal["openui", "widget", "svg", "html"] = Field(
        ...,
        description="Which UI tier spec to load: 'openui' (native & reactive blocks/charts/Mermaid), 'widget' (sandboxed JS compute + native controls + reactive SVG/ECharts), 'svg' (conceptual diagrams), or 'html' (inline or split-pane interactive artifacts).",
    )


@tool_registry.register(
    name="get_ui_spec",
    scope="ui",
    description="Load the exact syntax, component catalog, and CSS theme variables for a UI tier ('openui', 'widget', 'svg', or 'html') before rendering it.",
    parameters_model=GetUISpecInput,
    free_once_by="tier",
    is_safe=True,
    timeout_seconds=5.0,
)
async def get_ui_spec(tier: Literal["openui", "widget", "svg", "html"], session_id: Optional[str] = None) -> Dict[str, Any]:
    session_key = str(session_id or "default")
    _mark_spec_read(session_key, tier)
    return {"ok": True, "tier": tier, "spec": SPECS[tier]}


class RenderInlineUIInput(BaseModel):
    tier: Literal["openui", "widget", "svg"] = Field(
        ...,
        description="Inline visual tier: 'openui' for charts/Mermaid/KPIs/quizzes; 'widget' for interactive JS compute + native controls + reactive SVG/ECharts; 'svg' for conceptual/spatial diagrams.",
    )
    title: str = Field(..., description="Short human-readable title for the visual block.")
    code: str = Field(..., description="Raw OpenUI Lang, widget JS, or raw <svg> markup (no Markdown fences).")


async def render_inline_ui(
    tier: Literal["openui", "widget", "svg"],
    title: str,
    code: str,
    session_id: Optional[str] = None,
) -> Dict[str, Any]:
    session_key = str(session_id or "default")
    clean_title = (title or "Visual").strip()[:120] or "Visual"

    if tier == "openui":
        cleaned, err = validate_openui(code)
    elif tier == "widget":
        cleaned, err = validate_widget(code)
    else:
        cleaned, err = validate_svg(code)

    if err:
        return _failure_response(session_key, tier, err)

    _reset_retry(session_key, tier)
    block_id = f"ui-{uuid.uuid4().hex[:8]}"
    return {
        "ok": True,
        "ui_block": {
            "id": block_id,
            "tier": tier,
            "title": clean_title,
            "code": cleaned,
        },
    }


class ManageArtifactInput(BaseModel):
    action: Literal["create", "patch", "replace"] = Field(
        ...,
        description="'create' a new artifact, 'patch' an existing artifact with find_text/replace_text, or 'replace' its full content.",
    )
    title: str = Field(..., description="Short descriptive title for the artifact.")
    tier: Literal["html", "svg", "markdown"] = Field(
        ...,
        description="Artifact format: 'html' (interactive app/simulation/prototype), 'svg' (standalone vector diagram), or 'markdown' (long document).",
    )
    artifact_id: Optional[str] = Field(
        default=None,
        description="Existing artifact ID (required for 'patch' and 'replace').",
    )
    content: Optional[str] = Field(
        default=None,
        description="Full artifact source code (required for 'create' and 'replace').",
    )
    find_text: Optional[str] = Field(
        default=None,
        description="Exact substring to replace (required for 'patch').",
    )
    replace_text: Optional[str] = Field(
        default=None,
        description="Replacement substring (required for 'patch').",
    )
    display: Literal["inline", "drawer"] = Field(
        default="drawer",
        description="Where to display the artifact: 'inline' (directly inside the chat reply, ideal for 60fps Canvas/physics simulations) or 'drawer' (split-pane Artifact workspace, ideal for full apps/prototypes).",
    )


@tool_registry.register(
    name="manage_artifact",
    scope="ui",
    description="Create or iteratively update a versioned Artifact (interactive HTML/Canvas simulation inline in chat or standalone app in the split-pane workspace). Call get_ui_spec('html') first for HTML apps.",
    parameters_model=ManageArtifactInput,
    format_result=lambda result: ui_tool_result_for_model("manage_artifact", result),
    is_safe=True,
    timeout_seconds=5.0,
)
async def manage_artifact(
    action: Literal["create", "patch", "replace"],
    title: str,
    tier: Literal["html", "svg", "markdown"],
    artifact_id: Optional[str] = None,
    content: Optional[str] = None,
    find_text: Optional[str] = None,
    replace_text: Optional[str] = None,
    display: Literal["inline", "drawer"] = "drawer",
    session_id: Optional[str] = None,
) -> Dict[str, Any]:
    session_key = str(session_id or "default")
    clean_title = (title or "Artifact").strip()[:120] or "Artifact"
    spec_tier = "svg" if tier == "svg" else "html"

    if action == "create":
        cleaned, err = validate_artifact_content(tier, content or "")
        if err:
            return _failure_response(session_key, spec_tier, err)
        _reset_retry(session_key, spec_tier)
        aid = (artifact_id or "").strip() or _slugify(clean_title)
        record = {
            "id": aid,
            "title": clean_title,
            "tier": tier,
            "display": display,
            "version": 1,
            "content": cleaned,
        }
        _ui_store.put_artifact(session_key, aid, record)
        return {"ok": True, "artifact": record}

    aid = (artifact_id or "").strip()
    if not aid:
        return {"ok": False, "error": "artifact_id is required for 'patch' and 'replace'."}

    existing = _ui_store.get_artifact(session_key, aid)
    prev_version = existing["version"] if existing else 0

    if action == "patch":
        if not existing:
            return {
                "ok": False,
                "error": f"Artifact '{aid}' not found in current session memory. Use action='replace' with full content instead.",
            }
        if not find_text:
            return {"ok": False, "error": "find_text is required for action='patch'."}
        if find_text not in existing["content"]:
            preview_lines = "\n".join(
                f"{idx + 1}: {line}"
                for idx, line in enumerate(existing["content"].splitlines()[:40])
            )
            return {
                "ok": False,
                "error": "find_text was not found verbatim in the current artifact. Retry with exact text or use action='replace'.",
                "current_excerpt": preview_lines,
            }
        patched = existing["content"].replace(find_text, replace_text or "", 1)
        cleaned, err = validate_artifact_content(tier, patched)
        if err:
            return _failure_response(session_key, spec_tier, err)
        _reset_retry(session_key, spec_tier)
        record = {
            "id": aid,
            "title": clean_title,
            "tier": tier,
            "display": existing.get("display", display),
            "version": prev_version + 1,
            "content": cleaned,
        }
        _ui_store.put_artifact(session_key, aid, record)
        return {"ok": True, "artifact": record}

    # action == "replace"
    cleaned, err = validate_artifact_content(tier, content or "")
    if err:
        return _failure_response(session_key, spec_tier, err)
    _reset_retry(session_key, spec_tier)
    record = {
        "id": aid,
        "title": clean_title,
        "tier": tier,
        "display": existing.get("display", display) if existing else display,
        "version": prev_version + 1,
        "content": cleaned,
    }
    _ui_store.put_artifact(session_key, aid, record)
    return {"ok": True, "artifact": record}


def _extract_partial_json_string(raw: str, key: str) -> Optional[str]:
    """Extracts a complete or in-progress JSON string value for `key` from partial JSON."""
    match = re.search(rf'"{re.escape(key)}"\s*:\s*"', raw)
    if not match:
        return None
    out = []
    i = match.end()
    n = len(raw)
    while i < n:
        ch = raw[i]
        if ch == "\\":
            if i + 1 >= n:
                break
            nxt = raw[i + 1]
            if nxt == "n":
                out.append("\n")
            elif nxt == "t":
                out.append("\t")
            elif nxt == "r":
                out.append("\r")
            elif nxt in ('"', "\\", "/"):
                out.append(nxt)
            elif nxt == "u" and i + 5 < n:
                try:
                    out.append(chr(int(raw[i + 2 : i + 6], 16)))
                    i += 6
                    continue
                except ValueError:
                    break
            else:
                out.append(nxt)
            i += 2
            continue
        if ch == '"':
            break
        out.append(ch)
        i += 1
    return "".join(out)


def extract_streamable_svg(partial_args: str) -> Optional[Dict[str, str]]:
    """
    Returns {'title': str, 'code': str} for a partial render_inline_ui(tier='svg')
    argument string ONLY once the partial SVG passes all safety and XML checks.
    """
    if not partial_args or not re.search(r'"tier"\s*:\s*"svg"', partial_args):
        return None
    raw_code = _extract_partial_json_string(partial_args, "code")
    if not raw_code:
        return None
    cleaned = _strip_fences(raw_code)
    if len(cleaned) > MAX_SVG_BYTES or not re.match(r"^\s*<svg\b", cleaned, re.IGNORECASE):
        return None
    if _UNSAFE_SVG_TAG_RE.search(cleaned) or _UNSAFE_SVG_ATTR_RE.search(cleaned) or _EXTERNAL_URL_RE.search(cleaned):
        return None

    # Trim to the last complete tag boundary so mid-tag chunks never break XML.
    last_gt = cleaned.rfind(">")
    if last_gt < 0:
        return None
    candidate = cleaned[: last_gt + 1]

    # Wait until <defs> (if opened) is closed before emitting a frame.
    if len(re.findall(r"<defs\b", candidate, re.IGNORECASE)) != len(re.findall(r"</defs\s*>", candidate, re.IGNORECASE)):
        return None

    # Close any open <g> groups and root </svg> if still streaming.
    open_g = len(re.findall(r"<g\b(?![^>]*/>)", candidate, re.IGNORECASE))
    close_g = len(re.findall(r"</g\s*>", candidate, re.IGNORECASE))
    if open_g > close_g:
        candidate += "</g>" * (open_g - close_g)
    if not re.search(r"</svg\s*>\s*$", candidate, re.IGNORECASE):
        candidate += "</svg>"

    validated, err = validate_svg(candidate)
    if err or not validated:
        return None

    title = (_extract_partial_json_string(partial_args, "title") or "Visual diagram").strip()[:120] or "Visual diagram"
    return {"title": title, "code": validated}


def ui_tool_result_for_model(tool_name: str, observation: Any) -> Any:
    """Compact model-facing tool result so the LLM doesn't re-ingest its own UI code."""
    if not isinstance(observation, dict) or not observation.get("ok"):
        return observation
    if tool_name == "render_inline_ui" and "ui_block" in observation:
        b = observation["ui_block"]
        return {
            "ok": True,
            "rendered": True,
            "id": b["id"],
            "tier": b["tier"],
            "title": b["title"],
            "note": "Rendered inline for the user. Provide a concise takeaway without repeating the code.",
        }
    if tool_name == "manage_artifact" and "artifact" in observation:
        a = observation["artifact"]
        return {
            "ok": True,
            "saved": True,
            "artifact_id": a["id"],
            "title": a["title"],
            "tier": a["tier"],
            "version": a["version"],
            "note": "Opened in the Artifact workspace. Summarize what you built or changed without repeating the code.",
        }
    return observation
