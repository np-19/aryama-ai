"""Private attachment bytes. Chat and Space records own the storage references."""

import asyncio
import hashlib
import logging
import shutil
import tempfile
from contextlib import asynccontextmanager
from typing import BinaryIO
import re
import uuid
from functools import lru_cache
from pathlib import Path
from urllib.parse import quote

from app.core.config import settings

logger = logging.getLogger(__name__)
_KEY = re.compile(r"(?:chat|documents)/[a-f0-9]{32}")
DOWNLOAD_TTL_SECONDS = 300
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


async def save_attachment(filename: str, data: bytes, *, namespace="chat", mime_type=None,
                          is_image=False, allow_s3=True) -> dict:
    attachment_id = uuid.uuid4()
    filename = Path(filename).name or "attachment"
    key = f"{namespace}/{attachment_id.hex}"
    preview_type = preview_content_type(data) if is_image else None
    use_s3 = allow_s3 and settings.STORAGE_DRIVER == "s3"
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
    }


def split_storage_key(storage_key: str) -> tuple[str, str]:
    backend, _, key = storage_key.partition(":")
    if backend == "r2":  # Legacy references use the configured S3 bucket.
        backend = "s3"
    if backend not in {"s3", "local"} or not _KEY.fullmatch(key):
        raise FileNotFoundError("Invalid attachment reference")
    return backend, key


def local_attachment_path(key: str) -> Path:
    return settings.PRIVATE_UPLOADS_DIR / key


async def download_url(key: str) -> str:
    return await asyncio.to_thread(
        _call_s3, "generate_presigned_url", ClientMethod="get_object",
        Params={"Bucket": settings.S3_BUCKET, "Key": key}, ExpiresIn=DOWNLOAD_TTL_SECONDS,
    )


async def read_attachment(attachment: dict) -> bytes:
    if key := attachment.get("storage_key"):
        backend, object_key = split_storage_key(key)
        if backend == "local":
            return await asyncio.to_thread(local_attachment_path(object_key).read_bytes)

        def read():
            obj = _call_s3("get_object", Bucket=settings.S3_BUCKET, Key=object_key)
            with obj["Body"] as body:
                return body.read()

        return await asyncio.to_thread(read)

    if legacy_path := attachment.get("disk_path"):
        path = Path(legacy_path).resolve()
        if path.is_relative_to(settings.UPLOADS_DIR.resolve()):
            return await asyncio.to_thread(path.read_bytes)
    raise FileNotFoundError("Attachment is unavailable")


async def load_attached_images(meta: dict) -> list[dict]:
    images = []
    for attachment in attachments_from(meta):
        if not attachment.get("is_image"):
            continue
        try:
            data = await read_attachment(attachment)
        except (OSError, AttachmentStorageError):
            continue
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
        entry = {key: value for key, value in item.items() if key not in {"storage_key", "disk_path"}}
        if item.get("storage_key") and item.get("id"):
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


def _store_document(filename: str, stream: BinaryIO) -> tuple[str, str]:
    """Copy the request spool in bounded reads. S3 can rewind the spool on retry."""
    key = f"documents/{uuid.uuid4().hex}"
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
        return f"s3:{key}", digest.hexdigest()

    path = local_attachment_path(key)
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        with path.open("wb") as dest:
            while block := stream.read(_DOCUMENT_BUFFER):
                digest.update(block)
                dest.write(block)
    except OSError as exc:
        path.unlink(missing_ok=True)
        raise AttachmentStorageError("Could not save attachment on disk") from exc
    return f"local:{key}", digest.hexdigest()


async def store_document(filename: str, stream: BinaryIO) -> tuple[str, str]:
    return await asyncio.to_thread(_store_document, filename, stream)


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
