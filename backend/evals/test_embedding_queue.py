import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import httpx
import pytest
from sqlalchemy import delete, update
from app.core import embedding_quota, embeddings, jobs
from app.db.database import AsyncSessionLocal
from app.db.models import User, UserMemory, Document, DocumentChunk, Space, SpaceSource, Session, EpisodeSummary, SessionSummary
from app.workers import embedding_worker as worker


async def test_daily_pause_survives_restart(monkeypatch):
    redis = AsyncMock()
    redis.ttl.return_value = -2
    monkeypatch.setattr(embedding_quota, "get_redis_client", lambda: redis)
    monkeypatch.setattr(embedding_quota, "_deadlines", {})
    monkeypatch.setattr(embeddings.settings, "CLOUDFLARE_ACCOUNT_ID", "test")
    monkeypatch.setattr(embeddings.settings, "CLOUDFLARE_API_TOKEN", "test")
    response = httpx.Response(429, json={"errors": [{"message": "Used up your daily free allocation"}]})
    client = AsyncMock()
    client.post.return_value = response
    monkeypatch.setattr(embeddings, "_get_http_client", lambda: client)
    assert await embeddings.get_embedding("example") is None
    assert redis.set.await_args.kwargs["exat"] % 86400 == 0
    embedding_quota._deadlines.clear()
    redis.ttl.return_value = 120
    assert await embeddings.get_embedding("example") is None
    client.post.assert_awaited_once()


async def test_embedding_recovery(monkeypatch):
    uid, sid, did = uuid4(), uuid4(), uuid4()
    space_id, source_id = uuid4(), uuid4()
    rows = [UserMemory(user_id=uid, fact_content="first"),
            EpisodeSummary(user_id=uid, session_id=sid, summary_content="episode",
                           start_turn_seq=1, end_turn_seq=2),
            SessionSummary(user_id=uid, session_id=sid, summary_content="digest"),
            DocumentChunk(document_id=did, chunk_text="chunk")]
    async with AsyncSessionLocal.begin() as db:
        db.add(User(id=uid, email=f"{uid}@example.com", password_hash="test"))
        await db.flush()
        db.add(Session(id=sid, user_id=uid, title="demo"))
        db.add(Space(id=space_id, name="demo", user_id=uid))
        await db.flush()
        db.add(SpaceSource(id=source_id, space_id=space_id, user_id=uid, kind="file", title="demo",
                           config={"embedding_warning": "pending"}))
        await db.flush()
        db.add(Document(id=did, source_id=source_id, user_id=uid, filename="demo.txt", file_type="txt"))
        await db.flush()
        db.add_all(rows)
    monkeypatch.setattr(embedding_quota, "remaining", AsyncMock(return_value=0))
    embed = AsyncMock(return_value=None)
    monkeypatch.setattr(worker, "get_embedding", embed)
    enqueue = AsyncMock()
    monkeypatch.setattr(worker, "enqueue_embedding", enqueue)
    try:
        await worker.enqueue_missing()
        tasks = [SimpleNamespace(name=kind, data={"id": str(row.id)})
                 for kind, row in zip(("memory", "episode", "summary", "chunk"), rows)]
        for task in tasks:
            enqueue.assert_any_await(task.name, task.data["id"], 0)
        with pytest.raises(worker.RetryEmbedding):
            await worker.process_embedding(tasks[3])

        async def edit(text):
            async with AsyncSessionLocal.begin() as db:
                await db.execute(update(UserMemory).where(UserMemory.id == rows[0].id).values(fact_content="edited"))
            return [1.0] * 1024

        embed.side_effect = edit
        with pytest.raises(worker.RetryEmbedding):
            await worker.process_embedding(tasks[0])
        embed.side_effect = None
        embed.return_value = [1.0] * 1024
        embed.reset_mock()
        for task, row in zip(tasks, rows):
            await worker.process_embedding(task)
            await worker.process_embedding(task)
            async with AsyncSessionLocal() as db:
                assert len((await db.get(type(row), row.id)).embedding) == 1024
        async with AsyncSessionLocal() as db:
            config = (await db.get(SpaceSource, source_id)).config
            assert config["embedded_chunks"] == 1 and "embedding_warning" not in config
        assert [call.args[0] for call in embed.await_args_list] == ["edited", "episode", "demo\ndigest", "chunk"]
    finally:
        async with AsyncSessionLocal.begin() as db:
            await db.execute(delete(User).where(User.id == uid))
    await worker.process_embedding(tasks[3])
    assert embed.await_count == 4


async def test_bullmq_duplicate_and_ack(monkeypatch):
    name = "test-embeddings-" + uuid4().hex
    monkeypatch.setattr(jobs, "EMBEDDING_JOBS", name)
    monkeypatch.setattr(jobs, "retry_delay", lambda *_: 0.01)
    queue = jobs._queue(name)
    stopped = asyncio.Event()
    received = []

    async def process(job):
        received.append(job.data)
        if len(received) == 1:
            raise worker.RetryEmbedding(0.1)
        stopped.set()

    try:
        for _ in range(2):
            await jobs.enqueue_embedding("memory", "synthetic")
        assert (await queue.getJobCounts("prioritized"))["prioritized"] == 1
        await asyncio.wait_for(jobs.run_job_worker(name, process, stopped), 10)
        assert received == [{"id": "synthetic"}] * 2
        assert await queue.getJobState("memory-synthetic") == "unknown"
    finally:
        await queue.obliterate(force=True)
        await queue.close()
        jobs._queues.pop(name, None)
