import asyncio
import logging
from typing import Callable, List, Optional
import httpx
from app.core.config import settings
from app.providers.error_logging import format_error

logger = logging.getLogger(__name__)

_http_client: Optional[httpx.AsyncClient] = None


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


def _cloudflare_configured() -> bool:
    return bool(
        settings.CLOUDFLARE_ACCOUNT_ID
        and settings.CLOUDFLARE_ACCOUNT_ID.strip()
        and settings.CLOUDFLARE_API_TOKEN
        and settings.CLOUDFLARE_API_TOKEN.strip()
    )


_TRANSIENT_EMBED_STATUSES = frozenset({429, 500, 502, 503, 504})


async def _cloudflare_embed_batch(texts: List[str]) -> Optional[List[Optional[List[float]]]]:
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
    for attempt in range(3):
        try:
            res = await client.post(url, headers=headers, json=payload)
            if res.status_code in (400, 413) and len(texts) > 1:
                mid = len(texts) // 2
                left = await _cloudflare_embed_batch(texts[:mid]) or [None] * mid
                right = await _cloudflare_embed_batch(texts[mid:]) or [None] * (len(texts) - mid)
                combined = left + right
                return combined if any(v is not None for v in combined) else None
            if res.status_code in _TRANSIENT_EMBED_STATUSES and attempt < 2:
                await asyncio.sleep(0.5 * (3 ** attempt))
                continue
            res.raise_for_status()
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
            if attempt < 2:
                await asyncio.sleep(0.5 * (3 ** attempt))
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
    cf_vecs = await _cloudflare_embed_batch([text.strip()])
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
    sem = asyncio.Semaphore(4)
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
