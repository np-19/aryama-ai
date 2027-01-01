"""Private attachment bytes. Chat, Space, and StoredFile records own the storage references."""

import asyncio
import hashlib
import logging
import re
import shutil
import tempfile
import uuid
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from functools import lru_cache
from pathlib import Path
from typing import BinaryIO
from urllib.parse import quote

from app.core.config import settings

logger = logging.getLogger(__name__)
_KEY = re.compile(r"users/[a-f0-9]{32}/(?:chat|documents)/[a-f0-9]{32}")
DOWNLOAD_TTL_SECONDS = 300
SPACE_UPLOAD_TTL_SECONDS = 15 * 60
_DOCUMENT_BUFFER = 1024 * 1024


class AttachmentStorageError(Exception):
    pass


@lru_cache(maxsize=4)
def _s3_client(endpoint, region, style, access_key, secret_key):
    import boto3
    from botocore.config import Config

    return boto3.client(
        "s3",
        endpoint_url=endpoint or None,
        aws_access_key_id=access_key,
        aws_secret_access_key=secret_key,
        region_name=region,
        config=Config(
            signature_version="s3v4",
            s3={"addressing_style": style},
            request_checksum_calculation="when_required",
            response_checksum_validation="when_required",
            connect_timeout=5,
            read_timeout=30,
        ),
    )


def _call_s3(operation, **kwargs):
    if settings.STORAGE_DRIVER != "s3":
        raise AttachmentStorageError("S3 is not configured")
    try:
        client = _s3_client(
            settings.S3_ENDPOINT_URL, settings.S3_REGION, settings.S3_ADDRESSING_STYLE,
            settings.S3_ACCESS_KEY_ID, settings.S3_SECRET_ACCESS_KEY.get_secret_value(),
        )
        return getattr(client, operation)(**kwargs)
    except Exception as exc:
        code = getattr(exc, "response", {}).get("Error", {}).get("Code")
        if code in {"NoSuchKey", "NotFound", "404"}:
            raise FileNotFoundError("Attachment no longer exists") from exc
        logger.warning("S3 %s failed (%s)", operation, code or type(exc).__name__)
        raise AttachmentStorageError("The file store could not complete the request") from exc


def preview_content_type(data: bytes) -> str | None:
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if data.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if data.startswith((b"GIF87a", b"GIF89a")):
        return "image/gif"
    if data.startswith(b"RIFF") and data[8:12] == b"WEBP":
        return "image/webp"
    if data[4:12] in (b"ftypavif", b"ftypavis"):
        return "image/avif"
    return None


def user_storage_key(user_id, namespace: str, file_id: uuid.UUID | None = None) -> str:
    if namespace not in {"chat", "documents"}:
        raise ValueError(f"Unsupported storage namespace: {namespace}")
    uid_hex = uuid.UUID(str(user_id)).hex
    fid_hex = (file_id or uuid.uuid4()).hex
    return f"users/{uid_hex}/{namespace}/{fid_hex}"


def space_upload_key(user_id, upload_id: uuid.UUID) -> str:
    return user_storage_key(user_id, "documents", upload_id)


async def save_attachment(
    filename: str,
    data: bytes,
    *,
    user_id,
    namespace: str = "chat",
    mime_type: str | None = None,
    is_image: bool = False,
    file_id: uuid.UUID | None = None,
) -> dict:
    attachment_id = file_id or uuid.uuid4()
    filename = Path(filename).name or "attachment"
    key = user_storage_key(user_id, namespace, attachment_id)
    preview_type = preview_content_type(data) if is_image else None
    sha256 = hashlib.sha256(data).hexdigest()
    use_s3 = settings.STORAGE_DRIVER == "s3"
    if use_s3:
        await asyncio.to_thread(
            _call_s3, "put_object", Bucket=settings.S3_BUCKET, Key=key, Body=data,
            ContentType=preview_type or "application/octet-stream",
            ContentDisposition="inline" if preview_type else f"attachment; filename*=UTF-8''{quote(filename, safe='')}",
            CacheControl="private, no-store",
        )
    else:
        path = local_attachment_path(key)

        def write():
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(data)

        try:
            await asyncio.to_thread(write)
        except OSError as exc:
            raise AttachmentStorageError("Could not save attachment on disk") from exc
    return {
        "id": str(attachment_id),
        "filename": filename,
        "size": len(data),
        "is_image": is_image,
        "mime_type": preview_type or mime_type or "application/octet-stream",
        "preview_content_type": preview_type,
        "storage_key": f"{'s3' if use_s3 else 'local'}:{key}",
        "sha256": sha256,
    }


def split_storage_key(storage_key: str) -> tuple[str, str]:
    backend, _, key = storage_key.partition(":")
    if backend not in {"s3", "local"} or not _KEY.fullmatch(key):
        raise FileNotFoundError("Invalid attachment reference")
    return backend, key


def local_attachment_path(key: str) -> Path:
    return settings.PRIVATE_UPLOADS_DIR / key


async def download_url(key: str, expires_at: datetime | None = None) -> str:
    ttl = DOWNLOAD_TTL_SECONDS
    if expires_at is not None:
        ttl = min(ttl, int((expires_at - datetime.now(timezone.utc)).total_seconds()))
        if ttl < 1:
            raise FileNotFoundError("Temporary chat expired")
    return await asyncio.to_thread(
        _call_s3, "generate_presigned_url", ClientMethod="get_object",
        Params={"Bucket": settings.S3_BUCKET, "Key": key}, ExpiresIn=ttl,
    )


async def presign_space_upload(user_id, upload_id: uuid.UUID, filename: str, size: int) -> tuple[str, dict]:
    headers = {
        "Content-Type": "application/octet-stream",
        "Content-Disposition": "attachment; filename*=UTF-8''" + quote(filename, safe=""),
        "Cache-Control": "private, no-store",
        "If-None-Match": "*",
    }
    url = await asyncio.to_thread(
        _call_s3, "generate_presigned_url", ClientMethod="put_object",
        Params={
            "Bucket": settings.S3_BUCKET, "Key": space_upload_key(user_id, upload_id),
            "ContentLength": size, "ContentType": headers["Content-Type"],
            "ContentDisposition": headers["Content-Disposition"],
            "CacheControl": headers["Cache-Control"], "IfNoneMatch": headers["If-None-Match"],
        },
        ExpiresIn=SPACE_UPLOAD_TTL_SECONDS,
    )
    return url, headers


async def space_upload_size(user_id, upload_id: uuid.UUID) -> int:
    metadata = await asyncio.to_thread(
        _call_s3, "head_object", Bucket=settings.S3_BUCKET, Key=space_upload_key(user_id, upload_id),
    )
    return metadata["ContentLength"]


class AttachmentSizeExceeded(ValueError):
    pass


async def read_attachment(attachment: dict, *, max_bytes: int | None = None) -> bytes:
    def read_bytes(body):
        data = body.read() if max_bytes is None else body.read(max_bytes + 1)
        if max_bytes is not None and len(data) > max_bytes:
            raise AttachmentSizeExceeded("Attachment exceeds the read limit")
        return data

    if key := attachment.get("storage_key"):
        backend, object_key = split_storage_key(key)
        if backend == "local":
            def read_local():
                with local_attachment_path(object_key).open("rb") as body:
                    return read_bytes(body)

            return await asyncio.to_thread(read_local)

        def read():
            obj = _call_s3("get_object", Bucket=settings.S3_BUCKET, Key=object_key)
            with obj["Body"] as body:
                return read_bytes(body)

        return await asyncio.to_thread(read)
    raise FileNotFoundError("Attachment is unavailable")


async def load_attached_images(meta: dict, *, max_file_bytes: int, max_total_bytes: int,
                               user_id=None, db=None) -> list[dict]:
    images = []
    items = attachments_from(meta)
    linked = {item.get("storage_key") for item in items if item.get("linked_file") and item.get("is_image")}
    if linked:
        from sqlalchemy import select
        from app.db.chat_history import accessible_file
        from app.db.database import AsyncSessionLocal
        from app.db.models import StoredFile

        query = select(StoredFile.storage_key).where(accessible_file(user_id), StoredFile.storage_key.in_(linked))
        if db is None:
            async with AsyncSessionLocal() as reader:
                allowed = set(await reader.scalars(query))
        else:
            allowed = set(await db.scalars(query))
        items = [item for item in items if not item.get("linked_file") or item.get("storage_key") in allowed]
    for attachment in items:
        if not attachment.get("is_image") or attachment.get("deleted"):
            continue
        if max_total_bytes <= 0:
            break
        try:
            data = await read_attachment(attachment, max_bytes=min(max_file_bytes, max_total_bytes))
        except (OSError, AttachmentStorageError, AttachmentSizeExceeded):
            continue
        max_total_bytes -= len(data)
        images.append({
            "bytes": data, "mime_type": attachment.get("mime_type") or "image/png",
            "filename": attachment.get("filename") or "image.png", "size": len(data),
        })
    return images


def attachments_from(meta: dict | None) -> list[dict]:
    meta = meta or {}
    entries = meta.get("attachments")
    if not isinstance(entries, list):
        entries = [meta.get("attachment")]
    return [entry for entry in entries if isinstance(entry, dict)]


def public_attachments(meta: dict | None, session_id, message_id) -> list[dict]:
    entries = []
    for item in attachments_from(meta):
        entry = {key: value for key, value in item.items() if key not in {"storage_key", "sha256"}}
        if not item.get("deleted") and item.get("storage_key") and item.get("id"):
            entry["download_path"] = f"/api/chat/sessions/{session_id}/messages/{message_id}/attachments/{item['id']}"
        entries.append(entry)
    return entries


def public_message_meta(meta: dict | None, session_id, message_id) -> dict:
    result = dict(meta or {})
    entries = public_attachments(meta, session_id, message_id)
    if entries:
        result.update(attachment=entries[0], attachments=entries)
    return result


async def delete_stored_attachments(storage_keys) -> set[str]:
    removed = set()
    for storage_key in {key for key in storage_keys if key}:
        try:
            # Legacy paths are accepted for deletion only, never for download.
            legacy = re.fullmatch(r"(local|s3|r2):((?:chat|documents)/[a-f0-9]{32})", storage_key)
            if legacy:
                backend, key = legacy.groups()
                if backend == "r2":
                    backend = "s3"
            else:
                backend, key = split_storage_key(storage_key)
            if backend == "s3":
                await asyncio.to_thread(_call_s3, "delete_object", Bucket=settings.S3_BUCKET, Key=key)
            else:
                await asyncio.to_thread(local_attachment_path(key).unlink, missing_ok=True)
        except FileNotFoundError:
            pass
        except (OSError, AttachmentStorageError):
            logger.warning("Could not clean up a saved attachment")
            continue
        removed.add(storage_key)
    return removed


def _store_document(filename: str, stream: BinaryIO, *, user_id, file_id: uuid.UUID | None = None) -> tuple[str, str, int]:
    """Copy the request spool in bounded reads. S3 can rewind the spool on retry."""
    key = user_storage_key(user_id, "documents", file_id)
    digest = hashlib.sha256()
    stream.seek(0)
    if settings.STORAGE_DRIVER == "s3":
        while block := stream.read(_DOCUMENT_BUFFER):
            digest.update(block)
        size = stream.tell()
        stream.seek(0)
        _call_s3(
            "put_object", Bucket=settings.S3_BUCKET, Key=key, Body=stream,
            ContentLength=size, ContentType="application/octet-stream",
            ContentDisposition="attachment; filename*=UTF-8''" + quote(filename, safe=""),
            CacheControl="private, no-store",
        )
        return f"s3:{key}", digest.hexdigest(), size

    path = local_attachment_path(key)
    size = 0
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        with path.open("wb") as dest:
            while block := stream.read(_DOCUMENT_BUFFER):
                digest.update(block)
                dest.write(block)
                size += len(block)
    except OSError as exc:
        path.unlink(missing_ok=True)
        raise AttachmentStorageError("Could not save attachment on disk") from exc
    return f"local:{key}", digest.hexdigest(), size


async def store_document(
    filename: str,
    stream: BinaryIO,
    *,
    user_id,
    file_id: uuid.UUID | None = None,
) -> tuple[str, str, int]:
    return await asyncio.to_thread(_store_document, filename, stream, user_id=user_id, file_id=file_id)


async def copy_stored_object(
    src_storage_key: str,
    *,
    dest_user_id,
    namespace: str = "documents",
    dest_file_id: uuid.UUID | None = None,
    filename: str,
    mime_type: str = "application/octet-stream",
) -> str:
    backend, src_key = split_storage_key(src_storage_key)
    dest_key = user_storage_key(dest_user_id, namespace, dest_file_id)
    if backend == "s3":
        await asyncio.to_thread(
            _call_s3,
            "copy_object",
            Bucket=settings.S3_BUCKET,
            CopySource={"Bucket": settings.S3_BUCKET, "Key": src_key},
            Key=dest_key,
            MetadataDirective="REPLACE",
            ContentType=mime_type or "application/octet-stream",
            ContentDisposition=f"attachment; filename*=UTF-8''{quote(Path(filename).name or 'file', safe='')}",
            CacheControl="private, no-store",
        )
        return f"s3:{dest_key}"

    src_path = local_attachment_path(src_key)
    dest_path = local_attachment_path(dest_key)

    def copy_local():
        dest_path.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(src_path, dest_path)

    await asyncio.to_thread(copy_local)
    return f"local:{dest_key}"


def _list_s3_keys(prefix: str = "") -> set[str]:
    keys: set[str] = set()
    token = None
    while True:
        kwargs = {"Bucket": settings.S3_BUCKET, "Prefix": prefix}
        if token:
            kwargs["ContinuationToken"] = token
        resp = _call_s3("list_objects_v2", **kwargs)
        for item in resp.get("Contents") or ():
            keys.add(f"s3:{item['Key']}")
        if not resp.get("IsTruncated"):
            break
        token = resp.get("NextContinuationToken")
    return keys


def _list_local_keys(prefix: str = "") -> set[str]:
    root = settings.PRIVATE_UPLOADS_DIR
    if not root.exists():
        return set()
    keys: set[str] = set()
    for path in root.rglob("*"):
        if path.is_file():
            rel = path.relative_to(root).as_posix()
            if not prefix or rel.startswith(prefix):
                keys.add(f"local:{rel}")
    return keys


async def list_stored_keys(prefix: str = "") -> set[str]:
    if settings.STORAGE_DRIVER == "s3":
        return await asyncio.to_thread(_list_s3_keys, prefix)
    return await asyncio.to_thread(_list_local_keys, prefix)


async def delete_user_prefix(user_id) -> int:
    prefix = f"users/{uuid.UUID(str(user_id)).hex}/"
    keys = await asyncio.to_thread(_list_local_keys, prefix)
    if settings.STORAGE_DRIVER == "s3":
        keys.update(await list_stored_keys(prefix))
    owned = {k for k in keys if k.partition(":")[2].startswith(prefix)
             and _KEY.fullmatch(k.partition(":")[2])}
    removed = await delete_stored_attachments(owned)
    if removed != owned:
        raise AttachmentStorageError("User file cleanup incomplete")
    return len(removed)


@asynccontextmanager
async def document_path(storage_key: str):
    """Give seekable parsers a file handle's backing path, including for remote objects."""
    backend, key = split_storage_key(storage_key)
    if backend == "local":
        yield local_attachment_path(key)
        return

    with tempfile.TemporaryDirectory(prefix="aryama-index-") as directory:
        path = Path(directory) / "document.pdf"

        def download():
            obj = _call_s3("get_object", Bucket=settings.S3_BUCKET, Key=key)
            with obj["Body"] as body, path.open("wb") as dest:
                shutil.copyfileobj(body, dest, length=_DOCUMENT_BUFFER)

        await asyncio.to_thread(download)
        yield path
