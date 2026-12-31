"""Migrate local and legacy-key uploads into user-wise S3 storage and backfill stored_files."""

import argparse
import asyncio
import hashlib
import mimetypes
import re
import uuid
from pathlib import Path
from urllib.parse import quote

from sqlalchemy import select
from sqlalchemy.orm.attributes import flag_modified

from app.core.config import settings
from app.db.database import AsyncSessionLocal
from app.db.models import Document, Message, Session as DbSession, StoredFile
from app.services.attachment_storage import _call_s3, attachments_from, user_storage_key

_USER_KEY_RE = re.compile(r"^s3:users/[a-f0-9]{32}/(?:chat|documents)/[a-f0-9]{32}$")
_LEGACY_KEY_RE = re.compile(r"^(local|s3|r2):((?:users/[a-f0-9]{32}/)?(?:chat|documents)/[a-f0-9]{32})$")


def _read_legacy_bytes(storage_key: str) -> tuple[bytes, str]:
    match = _LEGACY_KEY_RE.fullmatch(storage_key or "")
    if not match:
        raise FileNotFoundError(f"Unsupported key format: {storage_key}")
    backend, obj_key = match.group(1), match.group(2)
    if backend == "local":
        path = settings.PRIVATE_UPLOADS_DIR / obj_key
        return path.read_bytes(), str(path)
    obj = _call_s3("get_object", Bucket=settings.S3_BUCKET, Key=obj_key)
    with obj["Body"] as body:
        return body.read(), obj_key


def _put_user_object(dest_key: str, data: bytes, filename: str, mime_type: str) -> None:
    is_inline = mime_type.startswith("image/")
    _call_s3(
        "put_object",
        Bucket=settings.S3_BUCKET,
        Key=dest_key,
        Body=data,
        ContentLength=len(data),
        ContentType=mime_type or "application/octet-stream",
        ContentDisposition="inline" if is_inline else f"attachment; filename*=UTF-8''{quote(filename, safe='')}",
        CacheControl="private, no-store",
    )
    head = _call_s3("head_object", Bucket=settings.S3_BUCKET, Key=dest_key)
    if int(head["ContentLength"]) != len(data):
        raise RuntimeError(f"Size mismatch after upload for {dest_key}")


def _local_files_inventory() -> set[Path]:
    root = settings.PRIVATE_UPLOADS_DIR
    if not root.exists():
        return set()
    return {p.resolve() for p in root.rglob("*") if p.is_file()}


async def run_migration(*, apply: bool = False, delete_local: bool = False) -> dict:
    if apply and settings.STORAGE_DRIVER != "s3":
        raise RuntimeError("STORAGE_DRIVER must be 's3' to apply migration to object storage.")

    stats = {
        "migrated_docs": 0,
        "migrated_attachments": 0,
        "backfilled_stored_files": 0,
        "missing_sources": [],
        "unreferenced_local_files": [],
        "deleted_local_files": 0,
    }
    referenced_local_paths: set[Path] = set()
    migrated_local_paths: set[Path] = set()
    key_remap: dict[str, str] = {}

    async with AsyncSessionLocal() as db:
        existing_sf_keys = set(await db.scalars(select(StoredFile.storage_key)))

        # 1. Documents table
        docs = (await db.scalars(
            select(Document).where(Document.storage_key.isnot(None))
        )).all()
        for doc in docs:
            old_key = doc.storage_key
            if old_key.startswith("local:"):
                referenced_local_paths.add((settings.PRIVATE_UPLOADS_DIR / old_key.split(":", 1)[1]).resolve())

            new_key = key_remap.get(old_key)
            data = None
            if not new_key:
                if _USER_KEY_RE.fullmatch(old_key):
                    new_key = old_key
                else:
                    try:
                        data, src = await asyncio.to_thread(_read_legacy_bytes, old_key)
                    except Exception as exc:
                        stats["missing_sources"].append({"type": "document", "id": str(doc.id), "key": old_key, "error": str(exc)})
                        continue
                    dest_obj_key = user_storage_key(doc.user_id, "documents", doc.id)
                    new_key = f"s3:{dest_obj_key}"
                    mime_type = mimetypes.guess_type(doc.filename)[0] or "application/octet-stream"
                    if apply:
                        await asyncio.to_thread(_put_user_object, dest_obj_key, data, doc.filename, mime_type)
                    key_remap[old_key] = new_key
                    if old_key.startswith("local:"):
                        migrated_local_paths.add(Path(src).resolve())
                    stats["migrated_docs"] += 1

            if apply and doc.storage_key != new_key:
                doc.storage_key = new_key

            if new_key not in existing_sf_keys:
                if data is None:
                    try:
                        data, _ = await asyncio.to_thread(_read_legacy_bytes, new_key if apply else old_key)
                    except Exception:
                        data = b""
                sha = doc.content_hash or (hashlib.sha256(data).hexdigest() if data else None)
                mime_type = mimetypes.guess_type(doc.filename)[0] or "application/octet-stream"
                origin = "space_file" if doc.space_id else "chat_document"
                if apply:
                    db.add(StoredFile(
                        id=doc.id,
                        user_id=doc.user_id,
                        storage_key=new_key,
                        filename=doc.filename[:255],
                        mime_type=mime_type[:128],
                        size_bytes=len(data),
                        sha256=sha,
                        origin=origin,
                        space_id=doc.space_id,
                        session_id=doc.session_id,
                        document_id=doc.id,
                    ))
                existing_sf_keys.add(new_key)
                stats["backfilled_stored_files"] += 1

        # 2. Message attachments
        msg_rows = (await db.execute(
            select(Message, DbSession.user_id)
            .join(DbSession, DbSession.id == Message.session_id)
            .where(DbSession.user_id.isnot(None))
        )).all()

        for msg, user_id in msg_rows:
            entries = attachments_from(msg.meta)
            if not entries:
                continue
            meta_changed = False
            updated_entries = []
            for entry in entries:
                item = dict(entry)
                old_key = item.get("storage_key")
                if not old_key or item.get("deleted"):
                    updated_entries.append(item)
                    continue
                if old_key.startswith("local:"):
                    referenced_local_paths.add((settings.PRIVATE_UPLOADS_DIR / old_key.split(":", 1)[1]).resolve())

                is_image = bool(item.get("is_image"))
                ns = "chat" if (is_image or item.get("generated")) else "documents"
                new_key = key_remap.get(old_key)
                data = None
                if not new_key:
                    if _USER_KEY_RE.fullmatch(old_key):
                        new_key = old_key
                    else:
                        try:
                            data, src = await asyncio.to_thread(_read_legacy_bytes, old_key)
                        except Exception as exc:
                            stats["missing_sources"].append({"type": "message_attachment", "id": str(msg.id), "key": old_key, "error": str(exc)})
                            updated_entries.append(item)
                            continue
                        try:
                            fid = uuid.UUID(str(item.get("id")))
                        except Exception:
                            fid = uuid.uuid4()
                        dest_obj_key = user_storage_key(user_id, ns, fid)
                        new_key = f"s3:{dest_obj_key}"
                        mime_type = item.get("mime_type") or mimetypes.guess_type(item.get("filename") or "")[0] or "application/octet-stream"
                        if apply:
                            await asyncio.to_thread(_put_user_object, dest_obj_key, data, item.get("filename") or "attachment", mime_type)
                        key_remap[old_key] = new_key
                        if old_key.startswith("local:"):
                            migrated_local_paths.add(Path(src).resolve())
                        stats["migrated_attachments"] += 1

                if item.get("storage_key") != new_key:
                    item["storage_key"] = new_key
                    meta_changed = True

                if new_key not in existing_sf_keys:
                    if data is None:
                        try:
                            data, _ = await asyncio.to_thread(_read_legacy_bytes, new_key if apply else old_key)
                        except Exception:
                            data = b""
                    try:
                        fid = uuid.UUID(str(item.get("id")))
                    except Exception:
                        fid = uuid.uuid4()
                    origin = "generated_output" if item.get("generated") else ("chat_image" if is_image else "chat_document")
                    mime_type = item.get("mime_type") or "application/octet-stream"
                    if apply:
                        db.add(StoredFile(
                            id=fid,
                            user_id=user_id,
                            storage_key=new_key,
                            filename=(item.get("filename") or "attachment")[:255],
                            mime_type=mime_type[:128],
                            size_bytes=int(item.get("size") or len(data)),
                            sha256=hashlib.sha256(data).hexdigest() if data else None,
                            origin=origin,
                            session_id=msg.session_id,
                            message_id=msg.id,
                        ))
                    existing_sf_keys.add(new_key)
                    stats["backfilled_stored_files"] += 1
                updated_entries.append(item)

            if apply and meta_changed:
                new_meta = dict(msg.meta or {})
                new_meta["attachments"] = updated_entries
                new_meta["attachment"] = updated_entries[0]
                msg.meta = new_meta
                flag_modified(msg, "meta")

        if apply:
            await db.commit()

    all_local = _local_files_inventory()
    unreferenced = sorted(str(p) for p in (all_local - referenced_local_paths))
    stats["unreferenced_local_files"] = unreferenced

    if apply and delete_local:
        for path in migrated_local_paths:
            if path.is_file():
                path.unlink()
                stats["deleted_local_files"] += 1

    return stats


def main():
    parser = argparse.ArgumentParser(description="Migrate local/legacy uploads into user-wise S3 storage.")
    parser.add_argument("--apply", action="store_true", help="Perform uploads and DB updates (default is dry-run).")
    parser.add_argument("--delete-local", action="store_true", help="Delete migrated local files after --apply.")
    args = parser.parse_args()

    result = asyncio.run(run_migration(apply=args.apply, delete_local=args.delete_local))
    mode = "APPLY" if args.apply else "DRY-RUN"
    print(f"[{mode}] Migrated docs: {result['migrated_docs']}, attachments: {result['migrated_attachments']}, backfilled stored_files: {result['backfilled_stored_files']}")
    print(f"[{mode}] Missing sources: {len(result['missing_sources'])}, unreferenced local files: {len(result['unreferenced_local_files'])}, deleted local: {result['deleted_local_files']}")
    for miss in result["missing_sources"][:10]:
        print("  MISSING:", miss)


if __name__ == "__main__":
    main()
