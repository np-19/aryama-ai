"""Token estimates and history trimming for the model's context window."""

from typing import Any, Dict, List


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
