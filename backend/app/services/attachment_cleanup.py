"""Persist cleanup with the deletion so the worker can retry a failed object removal."""

import logging
from datetime import datetime, timezone

from sqlalchemy import delete, func, select, update
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.dialects.postgresql import insert

from app.db.database import AsyncSessionLocal
from app.db.models import AttachmentCleanupJob, Document, SpaceFileUpload
from app.services.attachment_storage import delete_stored_attachments, space_upload_key

logger = logging.getLogger(__name__)


async def queue_attachment_cleanup(db, keys):
    keys = {key for key in keys if key}
    if keys:
        await db.execute(insert(AttachmentCleanupJob).values([
            {"storage_key": key} for key in sorted(keys)
        ]).on_conflict_do_nothing())
    return keys


async def expire_space_file_uploads():
    async with AsyncSessionLocal.begin() as db:
        uploads = (await db.scalars(
            select(SpaceFileUpload).where(SpaceFileUpload.expires_at <= datetime.now(timezone.utc))
            .order_by(SpaceFileUpload.expires_at).limit(100).with_for_update(skip_locked=True)
        )).all()
        if not uploads:
            return
        stored = set(await db.scalars(select(Document.id).where(
            Document.id.in_([upload.id for upload in uploads]),
        )))
        await queue_attachment_cleanup(db, [
            f"s3:{space_upload_key(upload.user_id, upload.id)}" for upload in uploads if upload.id not in stored
        ])
        for upload in uploads:
            await db.delete(upload)


async def clean_queued_attachments(keys=None):
    if keys is not None and not keys:
        return
    try:
        async with AsyncSessionLocal.begin() as db:
            query = select(AttachmentCleanupJob.storage_key).order_by(AttachmentCleanupJob.created_at)
            if keys is not None:
                query = query.where(AttachmentCleanupJob.storage_key.in_(keys))
            jobs = (await db.scalars(query.limit(50).with_for_update(skip_locked=True))).all()
            if jobs:
                removed = await delete_stored_attachments(jobs)
                if removed:
                    await db.execute(delete(AttachmentCleanupJob).where(AttachmentCleanupJob.storage_key.in_(removed)))
                failed = set(jobs) - removed
                if failed:
                    # Let newer jobs proceed even if some objects keep failing.
                    await db.execute(update(AttachmentCleanupJob).where(
                        AttachmentCleanupJob.storage_key.in_(failed),
                    ).values(created_at=func.now()))
    except SQLAlchemyError as error:
        logger.warning("Attachment cleanup will retry (%s)", type(error).__name__)
