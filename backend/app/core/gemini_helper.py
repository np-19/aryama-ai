import asyncio
from typing import Optional
from google import genai
from google.genai import types

from app.core.config import settings
from app.core.retry import is_transient_gemini_error, retry_delay
from app.providers.error_logging import log_provider_failure

_client: Optional[genai.Client] = None


def get_background_genai_client() -> genai.Client:
    """Returns a shared Gemini client for background worker and arbiter calls."""
    global _client
    if _client is None:
        _client = genai.Client(
            api_key=settings.GEMINI_API_KEY,
            http_options={"api_version": "v1beta"}
        )
    return _client


async def generate_with_gemini_fallback(
    contents: str,
    system_instruction: str,
    temperature: float = 0.0,
    response_mime_type: Optional[str] = None,
) -> Optional[str]:
    """
    Executes async Gemini generation across configured background models with fallback on
    transient provider failures or invalid model names.
    """
    client = get_background_genai_client()
    config_kwargs = {
        "system_instruction": system_instruction,
        "temperature": temperature,
    }
    if response_mime_type:
        config_kwargs["response_mime_type"] = response_mime_type
    config = types.GenerateContentConfig(**config_kwargs)

    last_error: Optional[Exception] = None
    for model_name in settings.BACKGROUND_GEMINI_MODELS:
        for attempt in range(3):
            try:
                res = await client.aio.models.generate_content(
                    model=model_name,
                    contents=contents,
                    config=config,
                )
                candidates = getattr(res, "candidates", None) or []
                parts = getattr(getattr(candidates[0], "content", None), "parts", None) or [] if candidates else []
                non_thought = "".join(
                    str(getattr(p, "text", "") or "")
                    for p in parts
                    if not getattr(p, "thought", False) and getattr(p, "text", None)
                ).strip()
                text = non_thought or (res.text or "").strip()
                if text:
                    return text
                return None
            except Exception as exc:
                last_error = exc
                status = getattr(exc, "code", None)
                status = status if type(status) is int and 400 <= status <= 599 else None
                log_provider_failure(
                    "gemini", "background", model=model_name, status=status, error=exc,
                    reason=None if status else "request_failed", secret=settings.GEMINI_API_KEY,
                )
                if is_transient_gemini_error(exc) and attempt < 2:
                    await asyncio.sleep(retry_delay(attempt, 1.0, 10.0))
                    continue
                break

    if last_error:
        raise last_error
    return None
