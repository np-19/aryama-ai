"""BullMQ queue names, worker helpers, and job enqueue utilities."""
import asyncio
import json
import logging
import time

import httpx
from bullmq import Queue, Worker

from app.core.config import settings
from app.core.queue import get_redis_client
from app.core.retry import retry_delay

logger = logging.getLogger(__name__)
EMBEDDING_JOBS = "aryama-embeddings"
MEMORY_JOBS = "aryama-memory"
SOURCE_JOBS = "aryama-source-sync"
FILE_JOBS = "aryama-space-files"
_RETRIES = {MEMORY_JOBS: 5, SOURCE_JOBS: 3, FILE_JOBS: 5}
_queues: dict[str, Queue] = {}
_last_wake_at: float = 0.0
_wake_tasks: set[asyncio.Task] = set()
_WAKE_RETRY_SECONDS = 5


async def _ping_worker(url: str) -> None:
    failure = "no healthy response"
    try:
        async with asyncio.timeout(100), httpx.AsyncClient(timeout=15.0) as client:
            while True:
                try:
                    response = await client.get(url)
                except httpx.RequestError as exc:
                    failure = type(exc).__name__
                else:
                    if response.status_code == 200:
                        try:
                            health = response.json()
                        except ValueError:
                            health = None
                        if isinstance(health, dict) and health.get("service") == "aryama-worker":
                            return
                        failure = "unexpected health response"
                    else:
                        failure = f"HTTP {response.status_code}"
                        if response.status_code < 500 and response.status_code not in (408, 429):
                            break
                await asyncio.sleep(_WAKE_RETRY_SECONDS)
    except TimeoutError:
        pass
    logger.warning("Worker wake failed (%s). Check WORKER_WAKE_URL and worker service logs.", failure)


def notify_worker_wake(*, force: bool = False) -> bool:
    """Fire a non-blocking debounced GET to WORKER_WAKE_URL to wake a sleeping worker."""
    global _last_wake_at
    url = settings.WORKER_WAKE_URL.strip()
    if not url or _wake_tasks:
        return False
    now = time.monotonic()
    if not force and _last_wake_at and (now - _last_wake_at) < settings.WORKER_WAKE_DEBOUNCE_SECONDS:
        return False
    try:
        loop = asyncio.get_running_loop()
    except RuntimeError:
        return False
    _last_wake_at = now
    task = loop.create_task(_ping_worker(url))
    _wake_tasks.add(task)
    task.add_done_callback(_wake_tasks.discard)
    return True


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
    if queue == SOURCE_JOBS:
        # The database owns terminal state. A retained BullMQ ID must not
        # block republication after a stalled attempt or an interrupted commit.
        options.update(removeOnComplete=True, removeOnFail=True)
    try:
        await asyncio.wait_for(_queue(queue).add(name, data, options), timeout=5)
        notify_worker_wake()
        return True
    except Exception as error:
        logger.warning("Queue %s enqueue failed (%s)", queue, type(error).__name__)
        return False


async def enqueue_embedding(kind: str, record_id: str, delay_ms: int = 0):
    await asyncio.wait_for(_queue(EMBEDDING_JOBS).add(kind, {"id": record_id}, {
        "jobId": f"{kind}-{record_id}",
        "priority": 10 if kind == "chunk" else 1,
        "delay": delay_ms,
        "attempts": 2147483647,
        "backoff": {"type": "aryama-exponential"},
        "removeOnComplete": True,
        "removeOnFail": False,
    }), timeout=5)
    notify_worker_wake()


async def enqueue_memory_task(task_type: str, payload: dict) -> bool:
    return await _enqueue(MEMORY_JOBS, task_type, payload)


async def enqueue_source_sync_task(payload: dict) -> bool:
    return await recover_source_job(**payload, recovery=False)


async def source_queue_has_work() -> bool:
    counts = await _queue(SOURCE_JOBS).getJobCounts(
        "waiting", "active", "delayed", "paused", "prioritized", "waiting-children",
    )
    return any(counts.values())


async def recover_source_job(source_id: str, user_id: str, revision: str, *, recovery: bool = True) -> bool:
    # Simultaneous worker startups must enqueue the same revision only once.
    job_id = f"sync-{source_id}-{revision.replace(':', '')}"
    return await _enqueue(SOURCE_JOBS, "sync_space_source", {
        "source_id": source_id, "user_id": user_id, "revision": revision, "recovery": recovery,
    }, job_id)


async def enqueue_file_index(source_id: str, user_id: str) -> bool:
    return await _enqueue(FILE_JOBS, "index_space_file", {"source_id": source_id, "user_id": user_id}, source_id)


async def file_index_failed(source_id: str) -> bool:
    return await asyncio.wait_for(_queue(FILE_JOBS).getJobState(source_id), timeout=5) == "failed"


async def retry_file_index(source_id: str, user_id: str) -> bool:
    queue = _queue(FILE_JOBS)
    try:
        state = await asyncio.wait_for(queue.getJobState(source_id), timeout=5)
        if state in {"failed", "completed"}:
            await asyncio.wait_for(queue.remove(source_id), timeout=5)
    except Exception as error:
        logger.warning("Queue %s cleanup before retry failed (%s)", FILE_JOBS, type(error).__name__)
    return await enqueue_file_index(source_id, user_id)


async def close_job_queues() -> None:
    wake_tasks = list(_wake_tasks)
    _wake_tasks.clear()
    for task in wake_tasks:
        task.cancel()
    queues = list(_queues.values())
    _queues.clear()
    await asyncio.gather(
        *wake_tasks,
        *(queue.close() for queue in queues),
        return_exceptions=True,
    )


async def _close_worker_bounded(
    worker: Worker,
    *,
    force_stopped: asyncio.Event | None = None,
    grace_seconds: float = 3.0,
) -> None:
    """Pause the worker, wait briefly for active jobs, then force-close if still running."""
    try:
        await worker.pause(do_not_wait_active=True)
    except Exception:
        pass

    active = [t for t in getattr(worker, "processing", ()) if not t.done()]
    force = bool(force_stopped and force_stopped.is_set())
    if active and not force and grace_seconds > 0:
        processing_done = asyncio.ensure_future(
            asyncio.wait(active, return_when=asyncio.ALL_COMPLETED)
        )
        waiters: list[asyncio.Future] = [processing_done]
        force_task = asyncio.create_task(force_stopped.wait()) if force_stopped is not None else None
        if force_task is not None:
            waiters.append(force_task)
        try:
            await asyncio.wait(waiters, timeout=grace_seconds, return_when=asyncio.FIRST_COMPLETED)
        finally:
            for waiter in waiters:
                if not waiter.done():
                    waiter.cancel()
            await asyncio.gather(*waiters, return_exceptions=True)

    force = bool(force_stopped and force_stopped.is_set())
    still_running = any(not t.done() for t in getattr(worker, "processing", ()))
    await worker.close(force=force or still_running)


async def run_job_worker(
    name,
    processor,
    stopped: asyncio.Event,
    *,
    concurrency: int = 1,
    force_stopped: asyncio.Event | None = None,
    close_timeout: float = 3.0,
) -> None:
    if stopped.is_set():
        return

    async def process(job, _token):
        await processor(job)

    def backoff(attempts, _type, _error, _job):
        if name == EMBEDDING_JOBS:
            return max(getattr(_error, "delay_ms", 0),
                       round(retry_delay(min(attempts - 1, 10), 10, 1800) * 1000))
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
        await _close_worker_bounded(worker, force_stopped=force_stopped, grace_seconds=close_timeout)


async def import_legacy_jobs(*, prefix: str = "") -> int:
    redis = get_redis_client()
    imported = 0
    for name, ready, processing in (
        (MEMORY_JOBS, "memory_tasks_queue", "memory_tasks_processing"),
        (SOURCE_JOBS, "source_sync_queue", "source_sync_processing"),
    ):
        for key, delayed in ((processing, False), (ready, False), (f"{ready}_delayed", True)):
            key = prefix + key
            while True:
                if delayed:
                    tasks = await redis.zrange(key, 0, 63, withscores=True)
                else:
                    tasks = [(raw, 0) for raw in reversed(await redis.lrange(key, -64, -1))]

                if not tasks:
                    break
                for raw, score in tasks:
                    try:
                        job = json.loads(raw)
                        if (not isinstance(job, dict) or not isinstance(job.get("payload"), dict)
                                or not all(isinstance(job.get(k), str) and job[k].strip()
                                           for k in ("task_id", "task_type"))
                                or ":" in job["task_id"]):
                            raise ValueError("Malformed legacy envelope")
                        attempts = max(1, _RETRIES[name] + 1 - int(job.get("attempts", 0)))
                    except (ValueError, TypeError, OverflowError):
                        logger.warning("Quarantining invalid legacy job from %s", key)
                        async with redis.pipeline(transaction=True) as pipe:
                            pipe.sadd(f"{key}:invalid", raw)
                            if delayed:
                                pipe.zrem(key, raw)
                            else:
                                pipe.lrem(key, 1, raw)
                            await pipe.execute()
                        continue
                    await _queue(name).add(job["task_type"], job["payload"], {
                        **_options(name),
                        "jobId": f"legacy-{job['task_id']}",
                        "attempts": attempts,
                        "delay": max(0, round(score - time.time() * 1000)),
                    })
                    if delayed:
                        await redis.zrem(key, raw)
                    else:
                        await redis.lrem(key, 1, raw)
                    imported += 1

    return imported


async def migrate_legacy_queue(stopped: asyncio.Event) -> None:
    """Drain once per startup. Bound each attempt and back off during outages."""
    delay = 1
    while not stopped.is_set():
        try:
            count = await asyncio.wait_for(import_legacy_jobs(), timeout=15)
            logger.info("Imported %s legacy jobs", count)
            return
        except Exception as exc:
            logger.warning("Legacy queue import unavailable (%s), retry in %ss", type(exc).__name__, delay)
            try:
                await asyncio.wait_for(stopped.wait(), timeout=delay)
            except TimeoutError:
                delay = min(60, delay * 2)
