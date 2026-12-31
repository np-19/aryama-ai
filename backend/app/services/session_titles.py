"""Generates and persists concise chat titles after the first successful reply."""
import asyncio
import logging
import re
import uuid
from typing import Optional

from app.core.gemini_helper import generate_with_gemini_fallback
from app.db.database import AsyncSessionLocal
from app.db.models import Session as DbSession
from app.db.guest_sessions import update_guest_session_title

logger = logging.getLogger(__name__)

TITLE_SYSTEM_INSTRUCTION = (
    "Generate a concise, descriptive 3-to-6 word chat title capturing the core topic or intent. "
    "Return ONLY the title text — no quotes, no markdown, no prefixes like 'Title:', and no "
    "trailing punctuation. Use natural sentence case."
)

_MAX_TITLE_LEN = 80
_TITLE_PREFIX_RE = re.compile(r"^(?:title|chat\s*title)\s*:\s*", re.IGNORECASE)
_background_title_tasks: set[asyncio.Task] = set()


def fallback_session_title(prompt: str) -> str:
    """Clean temporary placeholder title until AI title generation completes."""
    words = (prompt or "").split()
    if not words:
        return "New Chat"
    title = " ".join(words[:6]).strip()
    if len(title) > 60:
        title = title[:60].rsplit(" ", 1)[0].strip() or title[:60].strip()
    return title or "New Chat"


def sanitize_generated_title(raw: Optional[str]) -> Optional[str]:
    """Normalize LLM title output to a clean single-line title."""
    if not raw:
        return None
    line = next((part.strip() for part in raw.splitlines() if part.strip()), "")
    if not line:
        return None
    line = _TITLE_PREFIX_RE.sub("", line).strip()
    line = line.strip("`\"'#*_- ")
    line = re.sub(r"\s+", " ", line).strip()
    line = line.rstrip(".:;!?").strip()
    line = line.strip("`\"' ")
    if not line:
        return None
    if len(line) > _MAX_TITLE_LEN:
        line = line[:_MAX_TITLE_LEN].rsplit(" ", 1)[0].strip() or line[:_MAX_TITLE_LEN].strip()
    return line or None


async def generate_session_title(user_prompt: str, assistant_reply: str) -> Optional[str]:
    """Ask a lightweight Gemini model for a concise topic title for the first turn."""
    clean_user = (user_prompt or "").strip()[:500]
    clean_reply = (assistant_reply or "").strip()[:500]
    if not clean_user and not clean_reply:
        return None
    contents = f"User: {clean_user}\n\nAssistant: {clean_reply}"
    try:
        raw = await asyncio.wait_for(
            generate_with_gemini_fallback(
                contents=contents,
                system_instruction=TITLE_SYSTEM_INSTRUCTION,
                temperature=0.2,
            ),
            timeout=8.0,
        )
        return sanitize_generated_title(raw)
    except Exception as exc:
        logger.debug("Session title generation skipped (%s)", type(exc).__name__)
        return None


async def persist_session_title(
    session_id: str,
    user_id: Optional[str],
    title: str,
    expected_title: Optional[str] = None,
) -> bool:
    """Save the generated title only if the user has not manually renamed the session."""
    if not title:
        return False
    try:
        if user_id:
            sid = uuid.UUID(str(session_id))
            async with AsyncSessionLocal() as db:
                chat = await db.get(DbSession, sid)
                if chat is None:
                    return False
                if expected_title is not None and chat.title != expected_title:
                    return False
                chat.title = title
                await db.commit()
                return True
        return await update_guest_session_title(session_id, title, expected_title=expected_title)
    except Exception as exc:
        logger.warning("Could not save generated session title (%s)", type(exc).__name__)
        return False


async def generate_and_save_session_title(
    *,
    session_id: str,
    user_id: Optional[str],
    user_prompt: str,
    assistant_reply: str,
    expected_title: Optional[str] = None,
) -> Optional[str]:
    """Generate a semantic title for a new session and persist it if still unrenamed."""
    title = await generate_session_title(user_prompt, assistant_reply)
    if not title or title == expected_title:
        return None
    saved = await persist_session_title(session_id, user_id, title, expected_title=expected_title)
    return title if saved else None


def track_background_title_task(task: asyncio.Task) -> None:
    """Keep a strong reference to an in-flight title task until it finishes."""
    _background_title_tasks.add(task)
    task.add_done_callback(_background_title_tasks.discard)
