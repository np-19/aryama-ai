"""Test empty Redis recovery with a private queue and transaction-local source rows."""
from datetime import datetime, timezone
from uuid import uuid4

from sqlalchemy import text
from sqlalchemy.ext.asyncio import async_sessionmaker

from app.core import jobs
from app.db.database import engine
from app.services.source_sync import sync_space_source
from app.workers import source_worker


async def test_source_recovery(monkeypatch):
    name = "test-source-" + uuid4().hex
    monkeypatch.setitem(jobs._RETRIES, name, jobs._RETRIES[jobs.SOURCE_JOBS])
    monkeypatch.setattr(jobs, "SOURCE_JOBS", name)
    queue = jobs._queue(name)
    uid = uuid4()
    revision = datetime.now(timezone.utc)
    expected = set()
    try:
        async with engine.connect() as conn:
            await conn.execute(text(
                "CREATE TEMP TABLE space_sources (LIKE public.space_sources) ON COMMIT DROP"
            ))
            monkeypatch.setattr(source_worker, "AsyncSessionLocal", async_sessionmaker(conn))
            for kind, status in [
                ("note", "queued"), ("github_repo", "syncing"), ("url", "queued"),
                ("file", "queued"), ("note", "ready"), ("url", "error"),
                ("github_repo", "disconnected"),
            ]:
                sid = uuid4()
                if kind != "file" and status in ("queued", "syncing"):
                    expected.add(str(sid))
                await conn.execute(text("""
                    INSERT INTO pg_temp.space_sources
                    (id,user_id,space_id,kind,status,title,config,item_count,created_at,updated_at)
                    VALUES (:sid,:uid,:space,:kind,:status,'test','{}',0,:ts,:ts)
                """), dict(sid=sid, uid=uid, space=uuid4(), kind=kind, status=status, ts=revision))

            delayed = await queue.add("sync_space_source", {}, {"delay": 600000})
            await source_worker.recover_source_syncs()
            assert (await queue.getJobCounts("waiting"))["waiting"] == 0
            await delayed.remove()
            await source_worker.recover_source_syncs()
            assert await jobs.source_queue_has_work()
            await source_worker.recover_source_syncs()
            recovered = await queue.getJobs(["waiting"])
            assert len(recovered) == 3
            assert {job.data["source_id"] for job in recovered} == expected
            for job in recovered:
                assert job.data["user_id"] == str(uid)
                assert job.data["revision"] == revision.isoformat()

            # A later edit must invalidate a recovery job before it can claim a row.
            await conn.execute(text("UPDATE pg_temp.space_sources SET updated_at = updated_at + interval '1 second'"))
            original = await conn.scalar(text("SELECT max(updated_at) FROM pg_temp.space_sources"))
            async with source_worker.AsyncSessionLocal() as db:
                await sync_space_source(db, source_id=recovered[0].data["source_id"],
                                        user_id=str(uid), expected_revision=revision.isoformat())
            assert await conn.scalar(text("SELECT min(updated_at) FROM pg_temp.space_sources")) == original
    finally:
        await queue.obliterate(force=True)
        await queue.close()
        jobs._queues.pop(name, None)


async def test_terminal_job_cannot_block_republication(monkeypatch):
    from unittest.mock import AsyncMock
    add = AsyncMock()
    monkeypatch.setattr(jobs, "_queue", lambda _: type("Queue", (), {"add": add})())
    monkeypatch.setattr(jobs, "notify_worker_wake", lambda: None)
    payload = dict(source_id=str(uuid4()), user_id=str(uuid4()), revision=datetime.now(timezone.utc).isoformat())
    assert await jobs.enqueue_source_sync_task(payload)
    assert await jobs.recover_source_job(**payload)
    normal, recovery = [call.args for call in add.await_args_list]
    assert normal[2]["jobId"] == recovery[2]["jobId"]
    for _, data, options in (normal, recovery):
        assert data["revision"] == payload["revision"]
        assert options["removeOnComplete"] is True and options["removeOnFail"] is True
