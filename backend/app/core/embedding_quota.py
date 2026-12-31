"""Share confirmed daily exhaustion between the API and background workers."""
import logging
import time

from app.core.config import settings
from app.core.queue import get_redis_client

logger = logging.getLogger(__name__)
_deadlines = {}


def _key():
    return f"aryama:embedding-reset:{settings.CLOUDFLARE_ACCOUNT_ID}"


async def remaining():
    key = _key()
    now = time.time()
    if _deadlines.get(key, 0) <= now:
        try:
            ttl = await get_redis_client().ttl(key)
            if ttl > 0:
                _deadlines[key] = now + ttl
        except Exception:
            # Redis downtime must not disable interactive search.
            return 0
    return max(0, _deadlines.get(key, 0) - now)


async def record_daily_limit(response):
    try:
        errors = response.json()["errors"]
        if not any("daily free allocation" in item["message"].lower() for item in errors):
            return False
    except (ValueError, KeyError, TypeError, AttributeError):
        return False
    key = _key()
    reset = (int(time.time()) // 86400 + 1) * 86400
    _deadlines[key] = reset
    try:
        await get_redis_client().set(key, "1", exat=reset)
    except Exception:
        logger.warning("Embedding quota pause applies locally while Redis is unavailable")
    logger.warning("Cloudflare daily embedding allowance exhausted until midnight UTC")
    return True
