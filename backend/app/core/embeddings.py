import asyncio
from dataclasses import dataclass
from datetime import datetime, timezone
import email.utils
import logging
import math
import time
from typing import Callable, List, Optional
import httpx
from app.core.config import settings
from app.core import embedding_quota
from app.core.retry import retry_delay
from app.providers.error_logging import format_error

logger = logging.getLogger(__name__)

_http_client: Optional[httpx.AsyncClient] = None


@dataclass
class EmbeddingCooldown:
    until: float = 0.0
    consecutive: int = 0

    async def ready(self, max_wait: float | None) -> bool:
        # A concurrent 429 can extend the deadline while a batch is asleep.
        while (remaining := self.until - time.monotonic()) > 0:
            if max_wait is not None and remaining > max_wait:
                return False
            await asyncio.sleep(remaining)
        return True

    def throttle(self, retry_after: float | None, attempt: int, base: float, cap: float) -> float:
        now = time.monotonic()
        if now >= self.until:
            self.consecutive = min(self.consecutive + 1, 8)
        delay = retry_delay(max(attempt, self.consecutive - 1), base, cap)
        self.until = max(self.until, now + min(max(retry_after or 0.0, delay), 60.0))
        return self.until - now

    def succeeded(self, started: float) -> None:
        if started >= self.until:
            self.reset()

    def reset(self) -> None:
        self.until = 0.0
        self.consecutive = 0


_cooldown = EmbeddingCooldown()


def reset_embeddings_rate_limit() -> None:
    _cooldown.reset()


def _get_http_client() -> httpx.AsyncClient:
    global _http_client
    if _http_client is None or _http_client.is_closed:
        # Keep the embedding connection across turns that wait on model output.
        _http_client = httpx.AsyncClient(
            timeout=120.0,
            limits=httpx.Limits(max_connections=100, max_keepalive_connections=20, keepalive_expiry=60),
        )
    return _http_client


async def close_embeddings_client() -> None:
    global _http_client
    if _http_client is not None and not _http_client.is_closed:
        await _http_client.aclose()
    _http_client = None
    reset_embeddings_rate_limit()


def _cloudflare_configured() -> bool:
    return bool(
        settings.CLOUDFLARE_ACCOUNT_ID
        and settings.CLOUDFLARE_ACCOUNT_ID.strip()
        and settings.CLOUDFLARE_API_TOKEN
        and settings.CLOUDFLARE_API_TOKEN.strip()
    )


_TRANSIENT_EMBED_STATUSES = frozenset({429, 500, 502, 503, 504})


def _parse_retry_after(header_value: Optional[str], *, max_seconds: float = 60.0) -> Optional[float]:
    """Parses a numeric or HTTP-date Retry-After header into bounded seconds."""
    if not header_value:
        return None
    raw = header_value.strip()
    if not raw:
        return None
    try:
        seconds = float(raw)
    except ValueError:
        try:
            dt = email.utils.parsedate_to_datetime(raw)
        except (TypeError, ValueError):
            return None
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        seconds = (dt - datetime.now(timezone.utc)).total_seconds()
    if not math.isfinite(seconds) or seconds <= 0:
        return None
    return min(max(0.5, seconds), max_seconds)


async def _cloudflare_embed_batch(
    texts: List[str],
    *,
    max_attempts: int = 6,
    base_delay: float = 1.0,
    max_delay: float = 30.0,
    max_wait_on_rate_limit: Optional[float] = None,
) -> Optional[List[Optional[List[float]]]]:
    """Generates 1024-dim embeddings via Cloudflare Workers AI OpenAI-compatible endpoint."""
    if not _cloudflare_configured() or not texts:
        return None
    account_id = settings.CLOUDFLARE_ACCOUNT_ID.strip()
    api_token = settings.CLOUDFLARE_API_TOKEN.strip()
    url = f"https://api.cloudflare.com/client/v4/accounts/{account_id}/ai/v1/embeddings"
    headers = {
        "Authorization": f"Bearer {api_token}",
        "Content-Type": "application/json",
    }
    payload = {
        "model": settings.CLOUDFLARE_EMBED_MODEL,
        "input": texts,
    }
    client = _get_http_client()
    for attempt in range(max_attempts):
        if await embedding_quota.remaining():
            return None
        if not await _cooldown.ready(max_wait_on_rate_limit):
            logger.warning("Cloudflare cooldown exceeds interactive embedding wait limit.")
            return None
        started = time.monotonic()
        try:
            res = await client.post(url, headers=headers, json=payload)
            if res.status_code in (400, 413) and len(texts) > 1:
                mid = len(texts) // 2
                left = await _cloudflare_embed_batch(
                    texts[:mid],
                    max_attempts=max_attempts,
                    base_delay=base_delay,
                    max_delay=max_delay,
                    max_wait_on_rate_limit=max_wait_on_rate_limit,
                ) or [None] * mid
                right = await _cloudflare_embed_batch(
                    texts[mid:],
                    max_attempts=max_attempts,
                    base_delay=base_delay,
                    max_delay=max_delay,
                    max_wait_on_rate_limit=max_wait_on_rate_limit,
                ) or [None] * (len(texts) - mid)
                combined = left + right
                return combined if any(v is not None for v in combined) else None
            if res.status_code == 429:
                if await embedding_quota.record_daily_limit(res):
                    return None
                wait_s = _cooldown.throttle(
                    _parse_retry_after(res.headers.get("retry-after")), attempt, base_delay, max_delay
                )
                if attempt + 1 < max_attempts:
                    if max_wait_on_rate_limit is not None and wait_s > max_wait_on_rate_limit:
                        logger.warning(
                            "Cloudflare embeddings rate-limited (429, %.1fs); skipping interactive embedding.",
                            wait_s,
                        )
                        return None
                    logger.warning(
                        "Cloudflare embeddings rate-limited (429); backing off %.1fs (attempt %d/%d)",
                        wait_s,
                        attempt + 1,
                        max_attempts,
                    )
                    continue
            if res.status_code in _TRANSIENT_EMBED_STATUSES and attempt + 1 < max_attempts:
                await asyncio.sleep(retry_delay(attempt, base_delay, max_delay))
                continue
            res.raise_for_status()
            _cooldown.succeeded(started)
            data = res.json().get("data")
            if not isinstance(data, list) or len(data) != len(texts):
                return None
            ordered = sorted(data, key=lambda item: item.get("index", 0))
            vectors: List[Optional[List[float]]] = [
                item.get("embedding") if isinstance(item.get("embedding"), list) and len(item.get("embedding")) > 0 else None
                for item in ordered
            ]
            if any(v is not None for v in vectors):
                return vectors
            return None
        except (httpx.RequestError, TimeoutError) as e:
            if attempt + 1 < max_attempts:
                await asyncio.sleep(retry_delay(attempt, base_delay, max_delay))
                continue
            logger.warning("Cloudflare embedding request failed: %s", format_error(e, settings.CLOUDFLARE_API_TOKEN))
            return None
        except Exception as e:
            logger.warning("Cloudflare embedding request failed: %s", format_error(e, settings.CLOUDFLARE_API_TOKEN))
            return None
    return None


async def get_embedding(text: str) -> Optional[List[float]]:
    """Asynchronously generates a 1024-dim embedding via Cloudflare Workers AI."""
    if not text or not text.strip():
        return None
    if not _cloudflare_configured():
        logger.warning("Cloudflare Workers AI embedding credentials are not configured.")
        return None
    cf_vecs = await _cloudflare_embed_batch(
        [text.strip()],
        max_attempts=3,
        base_delay=0.5,
        max_delay=4.0,
        max_wait_on_rate_limit=4.0,
    )
    if cf_vecs and len(cf_vecs) == 1 and cf_vecs[0]:
        return cf_vecs[0]
    return None


async def get_embeddings_batch(
    texts: List[str], batch_size: int = 16, on_progress: Optional[Callable[[int, int], None]] = None,
) -> List[Optional[List[float]]]:
    """Generates 1024-dim embeddings concurrently in batches via Cloudflare Workers AI."""
    results: List[Optional[List[float]]] = [None] * len(texts)
    if not _cloudflare_configured():
        logger.warning("Cloudflare Workers AI embedding credentials are not configured.")
        return results

    non_empty = [(idx, t.strip()) for idx, t in enumerate(texts) if t and t.strip()]
    if not non_empty:
        return results

    batches = [non_empty[start:start + batch_size] for start in range(0, len(non_empty), batch_size)]
    sem = asyncio.Semaphore(2)
    completed = 0
    if on_progress:
        on_progress(0, len(non_empty))

    async def _run_cf_batch(batch: List[tuple[int, str]]):
        nonlocal completed
        batch_texts = [t for _, t in batch]
        async with sem:
            vecs = await _cloudflare_embed_batch(batch_texts)
        completed += len(batch)
        if on_progress:
            on_progress(completed, len(non_empty))
        return batch, vecs

    cf_results = await asyncio.gather(*[_run_cf_batch(b) for b in batches])
    for batch, vecs in cf_results:
        if vecs and len(vecs) == len(batch):
            for (orig_idx, _), vec in zip(batch, vecs):
                if vec is not None:
                    results[orig_idx] = vec

    return results
