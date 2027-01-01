import asyncio
import json
from unittest.mock import AsyncMock
from uuid import uuid4

from app.core import jobs
from app.workers import memory_worker as worker


async def test_redis_down_does_not_block_maintenance(monkeypatch):
    called = asyncio.Event()
    async def fail():
        called.set()
        raise ConnectionError()
    async def maintain():
        await called.wait()
        shutdown()
    async def wait(*args, **kwargs):
        return
    def register(sig, fn):
        nonlocal shutdown
        shutdown = fn
    shutdown = None
    monkeypatch.setattr(asyncio.get_running_loop(), "add_signal_handler", register)
    monkeypatch.setattr(jobs, "import_legacy_jobs", fail)
    monkeypatch.setattr(worker, "run_periodic_maintenance", maintain)
    monkeypatch.setattr(worker, "run_job_worker", wait)
    monkeypatch.setattr(worker.settings, "WORKER_HEALTH_SERVER", False)
    for path in ("app.services.file_index.run_file_index_worker", "app.workers.source_worker.run_source_worker_loop",
                 "app.workers.embedding_worker.run_embeddings"):
        monkeypatch.setattr(path, wait)
    await asyncio.wait_for(worker.run_worker(), 3)
    restored = AsyncMock(side_effect=[ConnectionError(), 0])
    monkeypatch.setattr(jobs, "import_legacy_jobs", restored)
    await asyncio.wait_for(jobs.migrate_legacy_queue(asyncio.Event()), 3)
    assert restored.await_count == 2


async def test_legacy_invalid_between_valid_and_restart(monkeypatch):
    from redis.asyncio import Redis
    prefix = uuid4().hex
    redis = Redis.from_url(jobs.settings.REDIS_URL, decode_responses=True)
    key = prefix + "memory_tasks_queue"
    add = AsyncMock()
    monkeypatch.setattr(jobs, "get_redis_client", lambda: redis)
    monkeypatch.setattr(jobs, "_queue", lambda name: type("Queue", (), {"add": add})())
    def item(i):
        return json.dumps(dict(task_id=prefix+str(i), task_type="test", payload={}))
    try:
        await redis.lpush(key, item(1), prefix, item(2))
        assert await jobs.import_legacy_jobs(prefix=prefix) == 2
        assert await jobs.import_legacy_jobs(prefix=prefix) == 0
        assert await redis.sismember(key+":invalid", prefix)
        assert add.await_count == 2
    finally:
        await redis.srem(key+":invalid", prefix)
        await redis.aclose()
