"""Reconcile stored object keys against stored_files, active uploads, and cleanup jobs."""

import argparse
import asyncio
from datetime import datetime, timezone

from sqlalchemy import select

from app.core.config import settings
from app.db.database import AsyncSessionLocal
from app.db.models import AttachmentCleanupJob, SpaceFileUpload, StoredFile
from app.services.attachment_cleanup import clean_queued_attachments, queue_attachment_cleanup
from app.services.attachment_storage import list_stored_keys, space_upload_key


async def reconcile(*, prune_orphans: bool = False) -> dict:
    stored_keys = await list_stored_keys()

    async with AsyncSessionLocal() as db:
        db_keys = set(await db.scalars(select(StoredFile.storage_key)))
        pending_uploads = (await db.execute(
            select(SpaceFileUpload.user_id, SpaceFileUpload.id).where(
                SpaceFileUpload.completed.is_(False),
                SpaceFileUpload.expires_at > datetime.now(timezone.utc),
            )
        )).all()
        pending_keys = {
            f"{'s3' if settings.STORAGE_DRIVER == 's3' else 'local'}:{space_upload_key(uid, up_id)}"
            for uid, up_id in pending_uploads
        }
        queued_keys = set(await db.scalars(select(AttachmentCleanupJob.storage_key)))

        known_keys = db_keys | pending_keys | queued_keys
        orphan_objects = sorted(stored_keys - known_keys)
        dangling_records = sorted(db_keys - stored_keys)

        queued_count = 0
        if prune_orphans and orphan_objects:
            queued = await queue_attachment_cleanup(db, orphan_objects)
            await db.commit()
            await clean_queued_attachments(queued)
            queued_count = len(queued)

    return {
        "total_stored": len(stored_keys),
        "total_db": len(db_keys),
        "orphan_objects": orphan_objects,
        "dangling_records": dangling_records,
        "pruned_count": queued_count,
    }


def main():
    parser = argparse.ArgumentParser(description="Reconcile object storage against PostgreSQL stored_files.")
    parser.add_argument("--prune-orphans", action="store_true", help="Queue and remove orphaned storage objects.")
    args = parser.parse_args()

    result = asyncio.run(reconcile(prune_orphans=args.prune_orphans))
    print(f"Stored objects: {result['total_stored']}, DB records: {result['total_db']}")
    print(f"Orphan objects: {len(result['orphan_objects'])}, Dangling DB records: {len(result['dangling_records'])}, Pruned: {result['pruned_count']}")
    for key in result["orphan_objects"][:20]:
        print("  ORPHAN:", key)
    for key in result["dangling_records"][:20]:
        print("  DANGLING:", key)


if __name__ == "__main__":
    main()
