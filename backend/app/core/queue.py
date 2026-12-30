import json
import logging
import time
from typing import Optional, Any, Dict
import uuid
import redis.asyncio as redis
from app.core.config import settings
from app.core.retry import retry_delay

logger = logging.getLogger(__name__)

MEMORY_TASKS_QUEUE = "memory_tasks_queue"
MEMORY_TASKS_PROCESSING = "memory_tasks_processing"
SOURCE_SYNC_QUEUE = "source_sync_queue"
SOURCE_SYNC_PROCESSING = "source_sync_processing"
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

async def enqueue_memory_task(task_type: str, payload: Dict[str, Any], queue_name: str = MEMORY_TASKS_QUEUE) -> bool:
    """
    Pushes a memory task to the Redis list queue.
    task_type: 'reconcile_memory' | 'rollback_session_memories' | 'summarize_session'
    """
    try:
        client = get_redis_client()
        message = json.dumps({
            "task_id": str(uuid.uuid4()),
            "task_type": task_type,
            "payload": payload,
            "attempts": 0,
            "enqueued_at": time.time(),
        })
        await client.lpush(queue_name, message)
        return True
    except Exception as e:
        logger.warning(f"Failed to enqueue memory task '{task_type}': {e}")
        return False

_SCHEDULE_RETRY = """-- schedule retry
if ARGV[1] ~= '' and not redis.call('LPOS', KEYS[1], ARGV[1]) then return 0 end
local now = redis.call('TIME')
local due = now[1] * 1000 + math.floor(now[2] / 1000) + tonumber(ARGV[2])
redis.call('ZADD', KEYS[2], due, ARGV[3])
if ARGV[1] ~= '' then redis.call('LREM', KEYS[1], 1, ARGV[1]) end
return 1
"""

_PROMOTE_RETRIES = """-- promote retries
local now = redis.call('TIME')
local due = now[1] * 1000 + math.floor(now[2] / 1000)
local tasks = redis.call('ZRANGEBYSCORE', KEYS[1], '-inf', due, 'LIMIT', 0, 100)
for _, task in ipairs(tasks) do
  redis.call('LPUSH', KEYS[2], task)
  redis.call('ZREM', KEYS[1], task)
end
return #tasks
"""


async def _pop_task(ready: str, processing: str, timeout: int) -> Optional[Dict[str, Any]]:
    client = get_redis_client()
    await client.eval(_PROMOTE_RETRIES, 2, f"{ready}_delayed", ready)
    raw = await client.brpoplpush(ready, processing, timeout=timeout)
    if raw is None:
        return None
    try:
        task = json.loads(raw)
        task["_queue_raw"] = raw
        return task
    except (ValueError, TypeError):
        await client.lrem(processing, 1, raw)
        return None


async def _recover_tasks(ready: str, processing: str) -> int:
    client = get_redis_client()
    recovered = 0
    while await client.rpoplpush(processing, ready) is not None:
        recovered += 1
    return recovered


async def _schedule_retry(task: Dict[str, Any], ready: str, processing: str, max_attempts: int) -> None:
    client = get_redis_client()
    raw = task.get("_queue_raw") or ""
    attempts = int(task.get("attempts", task.get("_attempts", 0))) + 1
    if attempts > max_attempts:
        if raw:
            await client.lrem(processing, 1, raw)
        logger.error("Task exceeded retry limit (%s): %s", max_attempts, task.get("task_type"))
        return

    next_task = {key: value for key, value in task.items() if key not in ("_queue_raw", "_attempts")}
    next_task["attempts"] = attempts
    delay_ms = round(retry_delay(attempts - 1, 5, 300) * 1000)
    await client.eval(_SCHEDULE_RETRY, 2, processing, f"{ready}_delayed", raw, delay_ms, json.dumps(next_task))


async def pop_memory_task(timeout: int = 2, queue_name: str = MEMORY_TASKS_QUEUE) -> Optional[Dict[str, Any]]:
    try:
        return await _pop_task(queue_name, MEMORY_TASKS_PROCESSING, timeout)
    except Exception as e:
        logger.debug(f"Queue pop returned: {e}")
        return None


async def ack_memory_task(task: Dict[str, Any]) -> None:
    raw = task.get("_queue_raw")
    if raw:
        await get_redis_client().lrem(MEMORY_TASKS_PROCESSING, 1, raw)


async def recover_processing_tasks() -> int:
    return await _recover_tasks(MEMORY_TASKS_QUEUE, MEMORY_TASKS_PROCESSING)


async def retry_memory_task(task: Dict[str, Any], max_attempts: int = 5) -> None:
    await _schedule_retry(task, MEMORY_TASKS_QUEUE, MEMORY_TASKS_PROCESSING, max_attempts)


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


async def enqueue_source_sync_task(payload: Dict[str, Any]) -> bool:
    return await enqueue_memory_task("sync_space_source", payload, queue_name=SOURCE_SYNC_QUEUE)


async def pop_source_sync_task(timeout: int = 2) -> Optional[Dict[str, Any]]:
    try:
        return await _pop_task(SOURCE_SYNC_QUEUE, SOURCE_SYNC_PROCESSING, timeout)
    except Exception as e:
        logger.debug(f"Source queue pop returned: {e}")
        return None


async def ack_source_sync_task(task: Dict[str, Any]) -> None:
    raw = task.get("_queue_raw")
    if raw:
        await get_redis_client().lrem(SOURCE_SYNC_PROCESSING, 1, raw)


async def recover_source_sync_tasks() -> int:
    return await _recover_tasks(SOURCE_SYNC_QUEUE, SOURCE_SYNC_PROCESSING)


async def retry_source_sync_task(task: Dict[str, Any], max_attempts: int = 3) -> None:
    await _schedule_retry(task, SOURCE_SYNC_QUEUE, SOURCE_SYNC_PROCESSING, max_attempts)
