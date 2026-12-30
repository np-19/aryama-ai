"""BullMQ queue names, worker helpers, and job enqueue utilities."""
import asyncio
import json
import logging
import time

from bullmq import Queue, Worker

from app.core.config import settings
from app.core.queue import get_redis_client
from app.core.retry import retry_delay

logger = logging.getLogger(__name__)
MEMORY_JOBS = "aryama-memory"
SOURCE_JOBS = "aryama-source-sync"
FILE_JOBS = "aryama-space-files"
_RETRIES = {MEMORY_JOBS: 5, SOURCE_JOBS: 3, FILE_JOBS: 5}
_queues: dict[str, Queue] = {}


def _queue(name: str) -> Queue:
    if name not in _queues:
        _queues[name] = Queue(name, {"connection": settings.REDIS_URL})
    return _queues[name]


def _options(name: str) -> dict:
    return {
        "attempts": _RETRIES[name] + 1,
        "backoff": {"type": "aryama-exponential"},
        "removeOnComplete": {"age": 86400},
        "removeOnFail": {"age": 604800, "count": 10000},
    }


async def _enqueue(queue: str, name: str, data: dict, job_id: str | None = None) -> bool:
    options = _options(queue)
    if job_id:
        options["jobId"] = job_id
    try:
        await asyncio.wait_for(_queue(queue).add(name, data, options), timeout=5)
        return True
    except Exception as error:
        logger.warning("Queue %s enqueue failed (%s)", queue, type(error).__name__)
        return False


async def enqueue_memory_task(task_type: str, payload: dict) -> bool:
    return await _enqueue(MEMORY_JOBS, task_type, payload)


async def enqueue_source_sync_task(payload: dict) -> bool:
    return await _enqueue(SOURCE_JOBS, "sync_space_source", payload)


async def enqueue_file_index(source_id: str, user_id: str) -> bool:
    return await _enqueue(FILE_JOBS, "index_space_file", {"source_id": source_id, "user_id": user_id}, source_id)


async def file_index_failed(source_id: str) -> bool:
    return await asyncio.wait_for(_queue(FILE_JOBS).getJobState(source_id), timeout=5) == "failed"


async def close_job_queues() -> None:
    queues = list(_queues.values())
    _queues.clear()
    await asyncio.gather(*(queue.close() for queue in queues), return_exceptions=True)


async def run_job_worker(name, processor, stopped: asyncio.Event, *, concurrency: int = 1) -> None:
    if stopped.is_set():
        return

    async def process(job, _token):
        await processor(job)

    def backoff(attempts, _type, _error, _job):
        return round(retry_delay(attempts - 1, 5, 300) * 1000)

    worker = Worker(name, process, {
        "connection": settings.REDIS_URL,
        "concurrency": concurrency,
        "settings": {"backoffStrategy": backoff},
    })
    worker.on("error", lambda error, *_args: logger.warning("Worker %s error (%s)", name, type(error).__name__))
    worker.on("failed", lambda job, error: logger.warning(
        "Worker %s job %s failed (%s)", name, job.id if job else None, type(error).__name__,
    ))
    try:
        await stopped.wait()
    finally:
        await worker.close()


async def import_legacy_jobs() -> int:
    redis = get_redis_client()
    imported = 0
    for name, ready, processing in (
        (MEMORY_JOBS, "memory_tasks_queue", "memory_tasks_processing"),
        (SOURCE_JOBS, "source_sync_queue", "source_sync_processing"),
    ):
        for key, delayed in ((processing, False), (ready, False), (f"{ready}_delayed", True)):
            while True:
                if delayed:
                    tasks = await redis.zrange(key, 0, 63, withscores=True)
                else:
                    tasks = [(raw, 0) for raw in reversed(await redis.lrange(key, -64, -1))]

                if not tasks:
                    break
                for raw, score in tasks:
                    job = json.loads(raw)
                    await _queue(name).add(job["task_type"], job["payload"], {
                        **_options(name),
                        "jobId": f"legacy-{job['task_id']}",
                        "attempts": max(1, _RETRIES[name] + 1 - int(job.get("attempts", 0))),
                        "delay": max(0, round(score - time.time() * 1000)),
                    })
                    if delayed:
                        await redis.zrem(key, raw)
                    else:
                        await redis.lrem(key, 1, raw)
                    imported += 1

    return imported
