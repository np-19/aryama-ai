"""Per-user storage quota enforcement and unified StoredFile ledger operations."""

import uuid

from sqlalchemy import delete, func, literal, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.db.models import SpaceFileUpload, StoredFile, User
from app.services.attachment_cleanup import queue_attachment_cleanup
from app.services.attachment_storage import space_upload_key

STORAGE_ORIGINS = ("space_file", "chat_document", "chat_image", "generated_output")


class StorageQuotaError(Exception):
    def __init__(
        self,
        *,
        detail: str,
        reason: str,
        used_bytes: int,
        quota_bytes: int,
        required_bytes: int,
        file_count: int,
        max_files: int,
    ):
        super().__init__(detail)
        self.detail = detail
        self.reason = reason
        self.used_bytes = used_bytes
        self.quota_bytes = quota_bytes
        self.required_bytes = required_bytes
        self.file_count = file_count
        self.max_files = max_files


def _format_mb(num_bytes: int) -> str:
    mb = num_bytes / (1024 * 1024)
    return f"{mb:.1f} MiB" if mb < 10 else f"{mb:.0f} MiB"


async def lock_user_storage(db: AsyncSession, user_id: uuid.UUID) -> None:
    await db.execute(
        text("SELECT pg_advisory_xact_lock(hashtextextended(:k, 17))"),
        {"k": f"storage:{user_id}"},
    )


async def get_user_storage_summary(db: AsyncSession, user_id: uuid.UUID) -> dict:
    user_quota = await db.scalar(select(User.storage_quota_bytes).where(User.id == user_id))
    quota_bytes = int(user_quota) if user_quota is not None else settings.DEFAULT_USER_STORAGE_QUOTA_BYTES
    max_files = settings.DEFAULT_USER_MAX_FILES

    by_origin = {origin: {"bytes": 0, "count": 0} for origin in STORAGE_ORIGINS}
    used_bytes = 0
    file_count = 0

    # A completion swaps a pending reservation for a stored file atomically.
    # Read both sides in the same statement snapshot, even at READ COMMITTED.
    stored = select(
        StoredFile.origin, func.sum(StoredFile.size_bytes), func.count(StoredFile.id),
    ).where(StoredFile.user_id == user_id).group_by(StoredFile.origin)
    pending = select(
        literal(None), func.sum(SpaceFileUpload.size), func.count(SpaceFileUpload.id),
    ).where(
        SpaceFileUpload.user_id == user_id,
        SpaceFileUpload.completed.is_(False),
        SpaceFileUpload.expires_at > func.statement_timestamp(),
    )
    pending_bytes = pending_count = 0
    for origin, total_bytes, cnt in (await db.execute(stored.union_all(pending))).all():
        b, c = int(total_bytes or 0), int(cnt)
        if origin is None:
            pending_bytes, pending_count = b, c
            continue
        used_bytes += b
        file_count += c
        if origin in by_origin:
            by_origin[origin] = {"bytes": b, "count": c}

    return {
        "used_bytes": used_bytes,
        "pending_bytes": pending_bytes,
        "quota_bytes": quota_bytes,
        "file_count": file_count,
        "pending_count": pending_count,
        "max_files": max_files,
        "by_origin": by_origin,
    }


async def assert_storage_quota(
    db: AsyncSession,
    user_id: uuid.UUID,
    *,
    add_bytes: int,
    add_files: int = 1,
) -> dict:
    await lock_user_storage(db, user_id)
    summary = await get_user_storage_summary(db, user_id)
    effective_bytes = summary["used_bytes"] + summary["pending_bytes"]
    effective_count = summary["file_count"] + summary["pending_count"]

    if effective_bytes + add_bytes > summary["quota_bytes"]:
        raise StorageQuotaError(
            detail=(
                f"Storage limit reached ({_format_mb(effective_bytes)} of "
                f"{_format_mb(summary['quota_bytes'])} used). Delete files in Files to free up space."
            ),
            reason="bytes",
            used_bytes=effective_bytes,
            quota_bytes=summary["quota_bytes"],
            required_bytes=add_bytes,
            file_count=effective_count,
            max_files=summary["max_files"],
        )
    if effective_count + add_files > summary["max_files"]:
        raise StorageQuotaError(
            detail=(
                f"File count limit reached ({effective_count} of {summary['max_files']} files). "
                "Delete files in Files to free up space."
            ),
            reason="count",
            used_bytes=effective_bytes,
            quota_bytes=summary["quota_bytes"],
            required_bytes=add_bytes,
            file_count=effective_count,
            max_files=summary["max_files"],
        )
    return summary


def add_stored_file(
    db: AsyncSession,
    *,
    file_id: uuid.UUID,
    user_id: uuid.UUID,
    storage_key: str,
    filename: str,
    mime_type: str,
    size_bytes: int,
    sha256: str | None,
    origin: str,
    space_id: uuid.UUID | None = None,
    session_id: uuid.UUID | None = None,
    message_id: uuid.UUID | None = None,
    document_id: uuid.UUID | None = None,
) -> StoredFile:
    record = StoredFile(
        id=file_id,
        user_id=user_id,
        storage_key=storage_key,
        filename=filename[:255],
        mime_type=(mime_type or "application/octet-stream")[:128],
        size_bytes=int(size_bytes),
        sha256=sha256,
        origin=origin,
        space_id=space_id,
        session_id=session_id,
        message_id=message_id,
        document_id=document_id,
    )
    db.add(record)
    return record


async def delete_stored_files_by_keys(db: AsyncSession, storage_keys) -> None:
    keys = [key for key in storage_keys if key]
    if keys:
        await db.execute(delete(StoredFile).where(StoredFile.storage_key.in_(keys)))


async def purge_user_storage(db: AsyncSession, user_id: uuid.UUID) -> set[str]:
    keys = set(await db.scalars(select(StoredFile.storage_key).where(StoredFile.user_id == user_id)))
    pending_ids = list(await db.scalars(select(SpaceFileUpload.id).where(SpaceFileUpload.user_id == user_id)))
    for upload_id in pending_ids:
        keys.add(f"s3:{space_upload_key(user_id, upload_id)}")
    if pending_ids:
        await db.execute(delete(SpaceFileUpload).where(SpaceFileUpload.user_id == user_id))
    return await queue_attachment_cleanup(db, keys)
