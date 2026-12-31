"""Operator-selected public resources. The model supplies only a configured alias."""
import asyncio
import re
from urllib.parse import urlsplit

import httpx

from app.core.config import settings
from app.tools.web_search import _validate_public_url


async def dataset(alias):
    url = settings.SANDBOX_DATASETS.get(alias)
    if not url or not re.fullmatch(r"[A-Za-z0-9_.-]{1,80}", alias):
        raise ValueError("Unknown dataset")
    parsed = urlsplit(url)
    if parsed.scheme != "https" or parsed.port not in (None, 443):
        raise ValueError("Expected a public HTTPS endpoint")
    await asyncio.to_thread(_validate_public_url, url)
    async with httpx.AsyncClient(timeout=10, trust_env=False, follow_redirects=False) as client:
        async with client.stream("GET", url, headers={"Accept-Encoding": "identity"}) as response:
            if response.status_code != 200 or response.headers.get("content-encoding", "identity") != "identity":
                raise ValueError("Dataset unavailable")
            data = bytearray()
            async for chunk in response.aiter_raw():
                if len(data) + len(chunk) > 10 * 1024 * 1024:
                    raise ValueError("Dataset exceeds 10 MiB")
                data.extend(chunk)
    return bytes(data)
