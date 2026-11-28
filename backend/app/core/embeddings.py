import asyncio
from typing import List, Optional
import httpx
from app.core.config import settings

_http_client: Optional[httpx.AsyncClient] = None


def _get_http_client() -> httpx.AsyncClient:
    global _http_client
    if _http_client is None or _http_client.is_closed:
        _http_client = httpx.AsyncClient(timeout=120.0)
    return _http_client


def _cloudflare_configured() -> bool:
    return bool(
        settings.CLOUDFLARE_ACCOUNT_ID
        and settings.CLOUDFLARE_ACCOUNT_ID.strip()
        and settings.CLOUDFLARE_API_TOKEN
        and settings.CLOUDFLARE_API_TOKEN.strip()
    )


async def _cloudflare_embed_batch(texts: List[str]) -> Optional[List[List[float]]]:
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
    try:
        client = _get_http_client()
        res = await client.post(url, headers=headers, json=payload)
        res.raise_for_status()
        data = res.json().get("data")
        if not isinstance(data, list) or len(data) != len(texts):
            return None
        ordered = sorted(data, key=lambda item: item.get("index", 0))
        vectors = [item.get("embedding") for item in ordered]
        if all(isinstance(v, list) and len(v) > 0 for v in vectors):
            return vectors
        return None
    except Exception as e:
        print(f"Warning: Cloudflare embedding request failed: {e}")
        return None


async def get_embedding(text: str) -> Optional[List[float]]:
    """Asynchronously generates a 1024-dim embedding via Cloudflare Workers AI."""
    if not text or not text.strip():
        return None
    if not _cloudflare_configured():
        print("Warning: Cloudflare Workers AI embedding credentials are not configured.")
        return None
    cf_vecs = await _cloudflare_embed_batch([text.strip()])
    if cf_vecs and len(cf_vecs) == 1:
        return cf_vecs[0]
    return None


async def get_embeddings_batch(texts: List[str], batch_size: int = 32) -> List[Optional[List[float]]]:
    """Generates 1024-dim embeddings concurrently in batches via Cloudflare Workers AI."""
    results: List[Optional[List[float]]] = [None] * len(texts)
    if not _cloudflare_configured():
        print("Warning: Cloudflare Workers AI embedding credentials are not configured.")
        return results

    non_empty = [(idx, t.strip()) for idx, t in enumerate(texts) if t and t.strip()]
    if not non_empty:
        return results

    batches = [non_empty[start:start + batch_size] for start in range(0, len(non_empty), batch_size)]
    sem = asyncio.Semaphore(6)

    async def _run_cf_batch(batch: List[tuple[int, str]]):
        batch_texts = [t for _, t in batch]
        async with sem:
            vecs = await _cloudflare_embed_batch(batch_texts)
        return batch, vecs

    cf_results = await asyncio.gather(*[_run_cf_batch(b) for b in batches])
    for batch, vecs in cf_results:
        if vecs and len(vecs) == len(batch):
            for (orig_idx, _), vec in zip(batch, vecs):
                results[orig_idx] = vec

    return results
