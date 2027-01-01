"""Queue a committed source revision. Uploaded files have a separate indexing worker."""
from datetime import datetime, timezone

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import SpaceSource
from app.services.source_sync import source_sync_scheduler


async def _publish(db, targets):
    await db.commit()
    for source_id, user_id, revision in targets:
        await source_sync_scheduler.schedule(str(source_id), str(user_id), revision.isoformat())


async def queue_source(db: AsyncSession, source: SpaceSource) -> None:
    """Existing rows are locked by the editor before their configuration changes."""
    if source.kind not in {"note", "url", "github_repo"} or source.status == "disconnected":
        raise ValueError("Source cannot be synced")
    source.status = "queued"
    source.error_message = None
    source.updated_at = datetime.now(timezone.utc)
    db.add(source)
    await db.flush()
    await _publish(db, [(source.id, source.user_id, source.updated_at)])
    await db.refresh(source)


async def queue_push(db: AsyncSession, owner: str, repo: str, branch: str) -> int:
    # Eligibility is checked by the write itself, including after a concurrent disconnect.
    targets = (await db.execute(text("""
        UPDATE space_sources SET status = 'queued', error_message = NULL, updated_at = clock_timestamp()
        WHERE kind = 'github_repo' AND status <> 'disconnected'
          AND lower(config->>'owner') = lower(:owner)
          AND lower(config->>'repo') = lower(:repo)
          AND (config->>'branch' = :branch OR COALESCE(config->>'branch', '') = '')
        RETURNING id, user_id, updated_at
    """), {"owner": owner, "repo": repo, "branch": branch})).all()
    await _publish(db, targets)
    return len(targets)
