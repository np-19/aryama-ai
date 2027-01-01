import logging
from typing import Optional
import redis.asyncio as redis
from app.core.config import settings

logger = logging.getLogger(__name__)

_redis_pool: Optional[redis.Redis] = None


def get_redis_client() -> redis.Redis:
    global _redis_pool
    if _redis_pool is None:
        _redis_pool = redis.from_url(
            settings.REDIS_URL,
            decode_responses=True,
            socket_timeout=5.0,
            socket_connect_timeout=5.0,
        )
    return _redis_pool


async def close_redis():
    global _redis_pool
    if _redis_pool is not None:
        await _redis_pool.aclose()
        _redis_pool = None


async def set_redis_ex(key: str, ttl_seconds: int, value: str) -> bool:
    try:
        client = get_redis_client()
        await client.setex(key, ttl_seconds, value)
        return True
    except Exception:
        return False


async def get_and_delete_redis_key(key: str) -> Optional[str]:
    try:
        client = get_redis_client()
        val = await client.get(key)
        if val is not None:
            await client.delete(key)
        return val
    except Exception:
        return None
