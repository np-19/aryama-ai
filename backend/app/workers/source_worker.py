"""BullMQ worker for Space source synchronization."""
import asyncio
import uuid

from sqlalchemy import select

from app.core.jobs import SOURCE_JOBS, recover_source_job, run_job_worker, source_queue_has_work
from app.db.models import SpaceSource
from app.db.database import AsyncSessionLocal
from app.services.source_sync import sync_space_source


async def recover_source_syncs():
    """Rebuild an empty source queue from committed requests, preserving live retries."""
    async with AsyncSessionLocal() as db:
        rows = (await db.execute(
            select(SpaceSource.id, SpaceSource.user_id, SpaceSource.updated_at)
            .where(
                SpaceSource.kind.in_(("note", "url", "github_repo")),
                SpaceSource.status.in_(("queued", "syncing")),
            )
            .order_by(SpaceSource.updated_at, SpaceSource.id).limit(100)
        )).all()
    if not rows or await source_queue_has_work():
        return
    for source_id, user_id, revision in rows:
        if not await recover_source_job(str(source_id), str(user_id), revision.isoformat()):
            break


async def run_source_worker_loop(
    stopped: asyncio.Event,
    *,
    force_stopped: asyncio.Event | None = None,
) -> None:
    async def process(job):
        try:
            source_id = uuid.UUID(str(job.data.get("source_id") or ""))
            user_id = uuid.UUID(str(job.data.get("user_id") or ""))
        except ValueError:
            return
        # Revisionless legacy deliveries cannot identify their edit. The database
        # scan republishes outstanding queued/syncing rows after the queue drains.
        if not job.data.get("revision"):
            return
        async with AsyncSessionLocal() as db:
            await sync_space_source(
                db, source_id=str(source_id), user_id=str(user_id),
                expected_revision=job.data["revision"],
                recover_syncing=bool(job.data.get("recovery")),
                retry_pending=job.attemptsMade + 1 < job.opts.get("attempts", 1),
            )

    await run_job_worker(SOURCE_JOBS, process, stopped, force_stopped=force_stopped)
