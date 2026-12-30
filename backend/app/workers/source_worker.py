"""BullMQ worker for Space source synchronization."""
import asyncio
import uuid

from sqlalchemy import update

from app.core.jobs import SOURCE_JOBS, run_job_worker
from app.db.database import AsyncSessionLocal
from app.db.models import SpaceSource
from app.services.source_sync import sync_space_source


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
        try:
            async with AsyncSessionLocal() as db:
                await sync_space_source(db, source_id=str(source_id), user_id=str(user_id))
        except Exception:
            if job.attemptsMade + 1 < job.opts.get("attempts", 1):
                async with AsyncSessionLocal.begin() as db:
                    await db.execute(update(SpaceSource).where(
                        SpaceSource.id == source_id, SpaceSource.user_id == user_id, SpaceSource.status == "error",
                    ).values(status="queued"))
            raise

    await run_job_worker(SOURCE_JOBS, process, stopped, force_stopped=force_stopped)
