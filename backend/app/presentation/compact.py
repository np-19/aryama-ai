"""
History compaction for rich blocks.

Older assistant replies keep their prose but each closed block fence is
replaced by one summary line, e.g. ``[chart: p95 latency by concurrent users, 6 rows]``,
so old charts and tables don't fill the model's context. Only the text sent to
the model changes; stored messages are untouched, so the frontend's
``block_index`` (which counts every fence) stays valid.

Fence rules follow frontend/src/render/parseFences.js (CommonMark): ``` or ~~~
with 3+ characters, up to 3 spaces of indent, closed by the same character at
least as long with nothing else on the line. Other fences (code) are kept as
they are, and a block fence inside a code fence is not touched.
"""

import json
import re
from typing import Any, Dict, List, Optional

from app.presentation.guide import MODEL_BLOCK_KINDS

KEEP_LAST_ASSISTANT_TURNS = 2

_OPEN_RE = re.compile(r"^ {0,3}(`{3,}|~{3,})(.*)$")

# Header keys per kind (lowercase). Lines starting with one of these are not rows.
_HEADERS = {
    "chart": ("title", "unit", "subtitle", "type", "band", "bars", "right", "right_unit", "trend"),
    "compare": ("title", "pick", "criteria", "note"),
    "stats": ("title",),
    "timeline": ("title",),
    "choices": ("question", "multi"),
    "form": ("title", "description", "submit"),
    "ui": ("title", "label"),
    "diagram": ("title",),
    "mermaid": ("title",),
    "svg": (),
    "app": ("title",),
}
_TITLE_KEY = {"choices": "question"}
_FORM_FIELD_RE = re.compile(
    r"^[^:]+:\s*(text|textarea|number|select|radio|checkbox|date|email|dropdown|boolean)\b", re.I
)
_UNIT = {
    "chart": ("row", "rows"),
    "compare": ("row", "rows"),
    "stats": ("item", "items"),
    "timeline": ("item", "items"),
    "choices": ("option", "options"),
    "form": ("field", "fields"),
    "ui": ("element", "elements"),
    "diagram": ("node", "nodes"),
    "mermaid": ("line", "lines"),
    "svg": ("line", "lines"),
    "app": ("line", "lines"),
    "diff": ("changed line", "changed lines"),
    "files": ("file", "files"),
}


def _is_closer(line: str, char: str, length: int) -> bool:
    stripped = line.strip()
    if len(line) - len(line.lstrip(" ")) > 3 or not stripped:
        return False
    return len(stripped) >= length and set(stripped) == {char}


def _header(line: str, kind: str) -> Optional[tuple]:
    m = re.match(r"^\s*([A-Za-z][A-Za-z _-]*?)\s*:\s*(.*)$", line)
    key = m and re.sub(r"[ -]", "_", m.group(1).lower())
    if not m or key not in _HEADERS[kind]:
        return None
    # A form field line wins over a header with the same key ("Description: textarea").
    if kind == "form" and _FORM_FIELD_RE.match(line):
        return None
    return key, m.group(2).strip()


def _summarise_json(kind: str, body: str) -> Optional[tuple]:
    try:
        data = json.loads(body)
    except (ValueError, TypeError):
        return None
    if not isinstance(data, dict):
        return None
    title = str(data.get(_TITLE_KEY.get(kind, "title")) or "").strip()
    items = data.get("options" if kind == "choices" else "data")
    return title, len(items) if isinstance(items, list) else 0


def summarise_block(kind: str, lines: List[str]) -> str:
    """One-line stand-in for a closed block fence."""
    title, count = "", 0
    body = "\n".join(lines).strip()
    parsed = _summarise_json(kind, body) if body[:1] in ("{", "[") else None
    if kind in ("diff", "files"):
        head = re.match(r"\s*title\s*:\s*(.+)", lines[0]) if lines else None
        title = head.group(1).strip() if head else ""
        if kind == "diff":
            count = sum(1 for line in lines if re.match(r"^[+-](?![+-]{2}\s)", line))
            if not title:
                path = next((line[6:].strip() for line in lines if line.startswith("+++ b/")), "")
                title = path
        else:
            count = sum(1 for line in lines if re.match(r"^\s*(={2,}\s*\S|###\s+\S+[./])", line))
    elif kind in ("svg", "app"):
        head = re.match(r"\s*title\s*:\s*(.+)", lines[0]) if kind == "app" and lines else None
        m = head or re.search(r"<title[^>]*>([^<]*)</title>", body, re.I)
        title = m.group(1).strip() if m else ""
        count = sum(1 for line in lines if line.strip()) - (1 if head else 0)
    elif parsed:
        title, count = parsed
    else:
        title_key = _TITLE_KEY.get(kind, "title")
        rows = 0
        for line in lines:
            if not line.strip() or re.match(r"^\s*\|?[\s:|-]*-{3,}[\s:|-]*$", line):
                continue
            head = _header(line, kind)
            if head:
                if head[0] == title_key and not title:
                    title = head[1]
                continue
            if kind != "diagram" or re.match(r"^\s*\|?\s*node\s*\|", line):
                rows += 1
        if kind == "chart" and rows:
            rows -= 1  # first CSV row is the column names
        count = rows
    singular, plural = _UNIT[kind]
    count_text = f"{count} {singular if count == 1 else plural}"
    title = " ".join(title.split())[:120]
    return f"[{kind}: {title}, {count_text}]" if title else f"[{kind}: {count_text}]"


def compact_blocks(text: str) -> str:
    """Replace every closed block fence in ``text`` with its summary line."""
    if not text or ("```" not in text and "~~~" not in text):
        return text
    lines = text.split("\n")
    out: List[str] = []
    i = 0
    while i < len(lines):
        m = _OPEN_RE.match(lines[i])
        if not m or (m.group(1)[0] == "`" and "`" in m.group(2)):
            out.append(lines[i])
            i += 1
            continue
        fence = m.group(1)
        lang = (m.group(2).strip().split() or [""])[0].lower()
        end = next(
            (j for j in range(i + 1, len(lines)) if _is_closer(lines[j], fence[0], len(fence))),
            None,
        )
        if end is None:
            # Unclosed fence: it runs to the end of the text; leave it alone.
            out.extend(lines[i:])
            break
        if lang in MODEL_BLOCK_KINDS:
            out.append(summarise_block(lang, lines[i + 1:end]))
        else:
            out.extend(lines[i:end + 1])
        i = end + 1
    return "\n".join(out)


def compact_history(
    chat_history: List[Dict[str, Any]], keep_last: int = KEEP_LAST_ASSISTANT_TURNS
) -> List[Dict[str, Any]]:
    """
    Copy of ``chat_history`` where every assistant message except the last
    ``keep_last`` has its closed block fences compacted. Input is not mutated.
    """
    assistant_idx = [i for i, m in enumerate(chat_history) if m.get("role") != "user"]
    older = set(assistant_idx[:-keep_last] if keep_last > 0 else assistant_idx)
    result = []
    for i, msg in enumerate(chat_history):
        if i in older and isinstance(msg.get("content"), str):
            compacted = compact_blocks(msg["content"])
            if compacted != msg["content"]:
                msg = {**msg, "content": compacted}
        result.append(msg)
    return result


# Rough token cost of one image in the history (providers bill roughly 250–1,500).
IMAGE_TOKENS = 1000


def _image_count(msg: Dict[str, Any]) -> int:
    meta = msg.get("meta") or {}
    atts = meta.get("attachments") or ([meta["attachment"]] if isinstance(meta.get("attachment"), dict) else [])
    return sum(1 for a in atts if isinstance(a, dict) and a.get("is_image"))


def estimate_tokens(msg: Dict[str, Any]) -> int:
    """chars/4 for the text plus a flat cost per image attachment."""
    content = msg.get("content")
    text = content if isinstance(content, str) else ""
    return len(text) // 4 + _image_count(msg) * IMAGE_TOKENS


def fit_history(chat_history: List[Dict[str, Any]], budget_tokens: int) -> tuple:
    """
    Drop the oldest messages until the rest fits ``budget_tokens``.
    The kept part always starts on a user message so turns stay whole.
    Returns ``(kept, dropped_count)``. Input is not mutated.
    """
    total = sum(estimate_tokens(m) for m in chat_history)
    start = 0
    while total > max(budget_tokens, 0) and start < len(chat_history):
        total -= estimate_tokens(chat_history[start])
        start += 1
    while start < len(chat_history) and chat_history[start].get("role") != "user":
        start += 1
    return chat_history[start:], start
