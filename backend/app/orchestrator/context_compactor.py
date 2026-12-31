"""
Context compaction for long chats.

Nothing changes until a chat's history reaches its budget (see HISTORY_SHARE in
agent.py). Until then every turn sends the same system prompt and history plus
one new message, so providers serve the earlier part from their prompt cache.

At the limit, the older messages (and any earlier summary) are folded into one
summary by the chat's own model. The newest messages stay verbatim. The summary
is stored on the session and goes into the system prompt, so the prompt stays
stable again until the next compaction.
"""

from typing import Any, Dict, List, Optional, Tuple

from app.orchestrator.memory_prompts import SUMMARY_EVIDENCE
from app.presentation.compact import estimate_tokens
from app.providers import LLMChunkType, LLMMessage, Role

# Share of the history budget kept verbatim after compacting (whole turns).
KEEP_RECENT_SHARE = 0.25

# Longest summary the model is asked for, and a hard cap in characters.
SUMMARY_WORDS = 800
SUMMARY_MAX_CHARS = 8000

SUMMARY_SYSTEM = f"""Compress the earlier chat into a continuation summary of at most {SUMMARY_WORDS} words.
{SUMMARY_EVIDENCE}
Merge <PreviousSummary> with <Transcript> into short headed bullet lists. Omit empty sections.
- User goal and constraints: preserve requests in order, exact requirements, form answers and choices.
- Decisions: record what was agreed, by whom and why. Mark replaced decisions as superseded if still relevant.
- Evidence and deliveries: preserve key numbers, versions, filenames, identifiers, errors and results. Retain relevant <tool_history> IDs with what their snippets actually show. Label incomplete checks and assistant-reported outcomes.
- Open work: list unresolved questions, untested hypotheses, promises and agreed next steps.
Reply with the summary only."""


def split_for_compaction(
    history: List[Dict[str, Any]], keep_recent_tokens: int
) -> Tuple[List[Dict[str, Any]], List[Dict[str, Any]]]:
    """
    Split into (older, recent). ``recent`` is the longest tail of whole turns
    (starting on a user message) that fits ``keep_recent_tokens``; at least the
    last turn is kept when one exists. ``older`` is everything before it.
    """
    start = len(history)
    used = 0
    for i in range(len(history) - 1, -1, -1):
        used += estimate_tokens(history[i])
        if used > keep_recent_tokens and start < len(history):
            break
        if history[i].get("role") == "user":
            start = i
    return history[:start], history[start:]


def render_transcript(previous_summary: str, older: List[Dict[str, Any]]) -> str:
    parts: List[str] = []
    if previous_summary.strip():
        parts.append(f"<PreviousSummary>\n{previous_summary.strip()}\n</PreviousSummary>")
    lines = []
    for msg in older:
        who = "USER" if msg.get("role") == "user" else "ASSISTANT"
        text = msg.get("content") if isinstance(msg.get("content"), str) else ""
        lines.append(f"{who}: {text.strip()}")
    parts.append("<Transcript>\n" + "\n\n".join(lines) + "\n</Transcript>")
    return "\n\n".join(parts)


async def summarize(
    provider: Any, previous_summary: str, older: List[Dict[str, Any]]
) -> Tuple[Optional[str], Dict[str, Any]]:
    """
    One model call, no tools. Returns (summary or None on failure, usage).
    """
    usage = {"input_tokens": 0, "output_tokens": 0, "cached_tokens": 0, "total_tokens": 0,
             "calls": 0, "estimated": False}
    transcript = render_transcript(previous_summary, older)
    text_parts: List[str] = []
    try:
        async for chunk in provider.stream_chat(
            messages=[LLMMessage(role=Role.USER, content=transcript)],
            system_instruction=SUMMARY_SYSTEM,
            tools=None,
            temperature=0.1,
        ):
            if chunk.type == LLMChunkType.TOKEN and chunk.text:
                text_parts.append(chunk.text)
            elif chunk.type == LLMChunkType.USAGE and chunk.usage:
                input_tokens = int(chunk.usage.get("input_tokens") or 0)
                output_tokens = int(chunk.usage.get("output_tokens") or 0)
                usage["input_tokens"] += input_tokens
                usage["output_tokens"] += output_tokens
                usage["cached_tokens"] += int(chunk.usage.get("cached_tokens") or 0)
                usage["total_tokens"] += int(chunk.usage.get("total_tokens") or (input_tokens + output_tokens))
                usage["calls"] += 1
                usage["estimated"] = usage["estimated"] or bool(chunk.usage.get("estimated"))
            elif chunk.type == LLMChunkType.ERROR:
                return None, usage
    except Exception as exc:
        import logging
        from app.providers.error_logging import format_error
        logging.getLogger(__name__).warning("[compact] context compaction failed: %s", format_error(exc))
        return None, usage
    summary = "".join(text_parts).strip()
    if not summary:
        return None, usage
    if not usage["calls"]:
        input_tokens = max(1, (len(SUMMARY_SYSTEM) + len(transcript)) // 4)
        output_tokens = max(1, sum(map(len, text_parts)) // 4)
        usage.update(input_tokens=input_tokens, output_tokens=output_tokens,
                     total_tokens=input_tokens + output_tokens, calls=1, estimated=True)
    return summary[:SUMMARY_MAX_CHARS], usage


def summary_block(summary: str) -> str:
    if not summary.strip():
        return ""
    return (
        "\n<EarlierInThisChat>\n"
        "Historical summary of earlier messages. Prefer later corrections and preserve uncertainty:\n"
        f"{summary.strip()}\n"
        "</EarlierInThisChat>\n"
    )
