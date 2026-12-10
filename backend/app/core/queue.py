import json
import logging
from typing import Optional, Any, Dict
import redis.asyncio as redis
from app.core.config import settings

logger = logging.getLogger(__name__)

MEMORY_TASKS_QUEUE = "memory_tasks_queue"
MEMORY_TASKS_PROCESSING = "memory_tasks_processing"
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
    task_type: 'extract_turn_facts' | 'rollback_session_memories' | 'summarize_session'
    """
    try:
        client = get_redis_client()
        message = json.dumps({
            "task_type": task_type,
            "payload": payload
        })
        await client.lpush(queue_name, message)
        return True
    except Exception as e:
        logger.warning(f"Failed to enqueue memory task '{task_type}': {e}")
        return False

async def pop_memory_task(timeout: int = 2, queue_name: str = MEMORY_TASKS_QUEUE) -> Optional[Dict[str, Any]]:
    """
    Blocks up to `timeout` seconds waiting for a memory task from the queue.
    """
    try:
        client = get_redis_client()
        # Move atomically to a processing list so a worker crash doesn't lose the job.
        result = await client.brpoplpush(queue_name, MEMORY_TASKS_PROCESSING, timeout=timeout)
        if result:
            task = json.loads(result)
            task["_queue_raw"] = result
            return task
    except Exception as e:
        logger.debug(f"Queue pop returned: {e}")
    return None

async def ack_memory_task(task: Dict[str, Any]) -> None:
    raw = task.get("_queue_raw")
    if raw:
        await get_redis_client().lrem(MEMORY_TASKS_PROCESSING, 1, raw)

async def recover_processing_tasks() -> int:
    """Return jobs stranded by a prior single-worker process to the ready queue."""
    client = get_redis_client()
    recovered = 0
    while True:
        raw = await client.rpop(MEMORY_TASKS_PROCESSING)
        if raw is None:
            return recovered
        await client.lpush(MEMORY_TASKS_QUEUE, raw)
        recovered += 1

async def retry_memory_task(task: Dict[str, Any], max_attempts: int = 3) -> None:
    raw = task.get("_queue_raw")
    if raw:
        await get_redis_client().lrem(MEMORY_TASKS_PROCESSING, 1, raw)
    attempts = int(task.get("_attempts", 0)) + 1
    task.pop("_queue_raw", None)
    task["_attempts"] = attempts
    if attempts < max_attempts:
        await get_redis_client().lpush(MEMORY_TASKS_QUEUE, json.dumps(task))
    else:
        logger.error("Memory task exceeded retry limit (%s): %s", max_attempts, task.get("task_type"))

async def close_redis():
    global _redis_pool
    if _redis_pool is not None:
        await _redis_pool.aclose()
        _redis_pool = None
