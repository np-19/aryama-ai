import uuid
from unittest.mock import AsyncMock

import pytest
from sqlalchemy import select

from app.core.config import settings
from app.db.database import AsyncSessionLocal
from app.db.models import Document, Message, SpaceSource, StoredFile, User
from app.services import attachment_storage as storage
from app.services.file_validation import validate_file_magic
from test_versions import open_chat


PNG = bytes.fromhex("89504e470d0a1a0a") + b"\x00" * 24


def test_magic_byte_validation():
    validate_file_magic(b"%PDF-1.7\n", "pdf", "doc.pdf")
    validate_file_magic(PNG, "png", "img.png")
    validate_file_magic(b"PK\x03\x04...", "docx", "a.docx")
    validate_file_magic(b"hello,world\n", "csv", "data.csv")
    with pytest.raises(ValueError, match="does not match"):
        validate_file_magic(b"not a pdf", "pdf", "fake.pdf")
    with pytest.raises(ValueError, match="does not match"):
        validate_file_magic(b"\x00\x01\x02", "txt", "bin.txt")


async def test_files_api_quotas_save_to_space_and_existing_attach(monkeypatch, tmp_path):
    monkeypatch.setattr(settings, "STORAGE_DRIVER", "local")
    monkeypatch.setattr(settings, "PRIVATE_UPLOADS_DIR", tmp_path)
    monkeypatch.setattr("app.services.document_ingest.get_embeddings_batch", AsyncMock(return_value=[None]))
    monkeypatch.setattr("app.api.files.enqueue_file_index", AsyncMock(return_value=True))

    async with open_chat() as chat:
        # 1. Upload chat image + chat document
        res = await chat.client.post(
            "/api/chat/stream",
            headers=chat.auth,
            data={"prompt": "Check files"},
            files={
                "images": ("pic.png", PNG, "image/png"),
                "files": ("notes.txt", b"Hello Aryama notes", "text/plain"),
            },
        )
        assert res.status_code == 200, res.text

        # 2. List files and summary
        listed = await chat.client.get("/api/files?sort=largest", headers=chat.auth)
        assert listed.status_code == 200, listed.text
        body = listed.json()
        assert body["total"] == 2
        assert body["summary"]["file_count"] == 2
        assert body["summary"]["used_bytes"] == len(PNG) + len(b"Hello Aryama notes")
        doc_item = next(i for i in body["items"] if i["filename"] == "notes.txt")
        img_item = next(i for i in body["items"] if i["filename"] == "pic.png")
        assert doc_item["can_save_to_space"] is True
        assert img_item["can_save_to_space"] is True

        # 3. Download owned file, reject other user
        dl = await chat.client.get(doc_item["download_path"], headers=chat.auth)
        assert dl.status_code == 200
        assert dl.content == b"Hello Aryama notes"

        other = await chat.client.post(
            "/api/auth/register",
            json={"email": f"other_{uuid.uuid4().hex}@example.com", "password": "Password123!"},
        )
        other_auth = {"Authorization": f"Bearer {other.json()['access_token']}"}
        assert (await chat.client.get(doc_item["download_path"], headers=other_auth)).status_code == 404

        # 4. Save chat file to Space
        space_res = await chat.client.post("/api/spaces", headers=chat.auth, json={"name": "Files Space"})
        assert space_res.status_code == 200
        space_id = space_res.json()["id"]

        saved = await chat.client.post(
            f"/api/files/{doc_item['id']}/save-to-space",
            headers=chat.auth,
            json={"space_id": space_id},
        )
        assert saved.status_code == 202, saved.text
        space_doc_id = saved.json()["id"]

        space_dl = await chat.client.get(f"/api/spaces/{space_id}/files/{space_doc_id}/download", headers=chat.auth)
        assert space_dl.status_code == 200
        assert space_dl.content == b"Hello Aryama notes"

        # 5. Attach existing file to a new chat without duplicating StoredFile
        before_count = (await chat.client.get("/api/files/summary", headers=chat.auth)).json()["file_count"]
        reused = await chat.client.post(
            "/api/chat/stream",
            headers=chat.auth,
            data={"prompt": "Reuse doc", "existing_file_ids": space_doc_id},
        )
        assert reused.status_code == 200, reused.text
        after_count = (await chat.client.get("/api/files/summary", headers=chat.auth)).json()["file_count"]
        assert after_count == before_count

        # Deleting the second chat must NOT delete the Space file
        second_sid = next(
            line for line in reused.text.splitlines() if line.startswith("data: ") and '"session_init"' in line
        )
        import json as _json
        sid2 = _json.loads(second_sid[6:])["session_id"]
        assert (await chat.client.delete(f"/api/chat/sessions/{sid2}", headers=chat.auth)).status_code == 200
        assert (await chat.client.get(f"/api/spaces/{space_id}/files/{space_doc_id}/download", headers=chat.auth)).status_code == 200

        # 6. Quota enforcement (413)
        async with AsyncSessionLocal.begin() as db:
            user = await db.scalar(select(User).where(User.id == uuid.UUID(doc_item["id"])).limit(1))
        me = await chat.client.get("/api/auth/me", headers=chat.auth)
        uid = uuid.UUID(me.json()["id"])
        async with AsyncSessionLocal.begin() as db:
            u = await db.get(User, uid)
            u.storage_quota_bytes = 60

        over = await chat.client.post(
            "/api/chat/stream",
            headers=chat.auth,
            data={"prompt": "Too big"},
            files={"files": ("big.txt", b"x" * 100, "text/plain")},
        )
        assert over.status_code == 413
        assert over.json()["code"] == "storage_quota_exceeded"

        # 7. Delete chat document via /api/files/{id}: frees quota, marks message attachment deleted
        msg_id = doc_item["message_id"]
        del_res = await chat.client.delete(f"/api/files/{doc_item['id']}", headers=chat.auth)
        assert del_res.status_code == 200
        assert del_res.json()["freed_bytes"] == len(b"Hello Aryama notes")

        async with AsyncSessionLocal() as db:
            msg = await db.get(Message, uuid.UUID(msg_id))
            deleted_att = next(a for a in msg.meta["attachments"] if a["filename"] == "notes.txt")
            assert deleted_att.get("deleted") is True
            assert "storage_key" not in deleted_att

        # 8. Bulk delete remaining files
        rem = (await chat.client.get("/api/files", headers=chat.auth)).json()["items"]
        bulk = await chat.client.post(
            "/api/files/bulk-delete",
            headers=chat.auth,
            json={"ids": [r["id"] for r in rem]},
        )
        assert bulk.status_code == 200
        assert len(bulk.json()["deleted_ids"]) == len(rem)
        final_summary = (await chat.client.get("/api/files/summary", headers=chat.auth)).json()
        assert final_summary["file_count"] == 0
        assert final_summary["used_bytes"] == 0
        async with AsyncSessionLocal() as db:
            assert await db.get(Document, uuid.UUID(space_doc_id)) is None
            assert await db.scalar(select(SpaceSource).where(SpaceSource.space_id == uuid.UUID(space_id))) is None


async def test_migration_and_reconciliation_scripts(monkeypatch, tmp_path):
    from scripts.migrate_uploads_to_s3 import run_migration
    from scripts.reconcile_storage import reconcile

    monkeypatch.setattr(settings, "STORAGE_DRIVER", "s3")
    monkeypatch.setattr(settings, "S3_BUCKET", "aryama-test")
    monkeypatch.setattr(settings, "S3_REGION", "us-west-2")
    monkeypatch.setattr(settings, "S3_ACCESS_KEY_ID", "k")
    monkeypatch.setattr(settings, "S3_SECRET_ACCESS_KEY", "s")
    monkeypatch.setattr(settings, "PRIVATE_UPLOADS_DIR", tmp_path)

    legacy_dir = tmp_path / "documents"
    legacy_dir.mkdir(parents=True)
    legacy_file = legacy_dir / ("a" * 32)
    legacy_file.write_bytes(b"legacy pdf bytes")
    unreferenced = tmp_path / "chat" / ("b" * 32)
    unreferenced.parent.mkdir(parents=True)
    unreferenced.write_bytes(b"orphan")

    s3_objects = {}

    def fake_s3(op, **kwargs):
        if op == "put_object":
            s3_objects[kwargs["Key"]] = kwargs["Body"]
        elif op == "head_object":
            return {"ContentLength": len(s3_objects[kwargs["Key"]])}
        elif op == "list_objects_v2":
            return {"Contents": [{"Key": k} for k in s3_objects], "IsTruncated": False}
        elif op == "delete_object":
            s3_objects.pop(kwargs["Key"], None)

    monkeypatch.setattr("scripts.migrate_uploads_to_s3._call_s3", fake_s3)
    monkeypatch.setattr(storage, "_call_s3", fake_s3)

    uid = uuid.uuid4()
    doc_id = uuid.uuid4()
    async with AsyncSessionLocal.begin() as db:
        db.add(User(id=uid, email=f"mig_{uid.hex}@example.com", password_hash="x"))
        await db.flush()
        db.add(Document(
            id=doc_id, user_id=uid, filename="legacy.txt", file_type="txt",
            storage_key=f"local:documents/{'a' * 32}",
        ))

    try:
        dry = await run_migration(apply=False)
        assert dry["migrated_docs"] == 1
        assert len(dry["unreferenced_local_files"]) >= 1

        applied = await run_migration(apply=True, delete_local=True)
        assert applied["migrated_docs"] == 1
        assert applied["deleted_local_files"] == 1
        assert not legacy_file.exists()

        expected_s3_key = f"users/{uid.hex}/documents/{doc_id.hex}"
        assert s3_objects[expected_s3_key] == b"legacy pdf bytes"

        s3_objects[f"users/{uid.hex}/chat/{'c' * 32}"] = b"orphan-s3"
        rec = await reconcile(prune_orphans=True)
        assert rec["pruned_count"] == 1
        assert f"users/{uid.hex}/chat/{'c' * 32}" not in s3_objects
    finally:
        async with AsyncSessionLocal.begin() as db:
            u = await db.get(User, uid)
            if u:
                await db.delete(u)


async def test_bulk_delete_mixed_doc_and_standalone_without_sa_warning(monkeypatch, tmp_path):
    import warnings
    from sqlalchemy.exc import SAWarning

    monkeypatch.setattr(settings, "STORAGE_DRIVER", "local")
    monkeypatch.setattr(settings, "PRIVATE_UPLOADS_DIR", tmp_path)
    monkeypatch.setattr("app.services.document_ingest.get_embeddings_batch", AsyncMock(return_value=[None]))
    monkeypatch.setattr("app.api.files.enqueue_file_index", AsyncMock(return_value=True))

    async with open_chat() as chat:
        await chat.client.post(
            "/api/chat/stream",
            headers=chat.auth,
            data={"prompt": "Upload both"},
            files={
                "images": ("img.png", PNG, "image/png"),
                "files": ("doc.txt", b"Doc body", "text/plain"),
            },
        )
        listed = (await chat.client.get("/api/files", headers=chat.auth)).json()["items"]
        doc_sf = next(i for i in listed if i["filename"] == "doc.txt")
        img_sf = next(i for i in listed if i["filename"] == "img.png")

        with warnings.catch_warnings():
            warnings.simplefilter("error", SAWarning)
            res = await chat.client.post(
                "/api/files/bulk-delete",
                headers=chat.auth,
                json={"ids": [doc_sf["id"], img_sf["id"], doc_sf["id"]]},
            )
        assert res.status_code == 200, res.text
        assert set(res.json()["deleted_ids"]) == {doc_sf["id"], img_sf["id"]}
        assert res.json()["freed_bytes"] == len(PNG) + len(b"Doc body")


async def test_list_files_pagination_tie_breakers():
    async with open_chat() as chat:
        me = (await chat.client.get("/api/auth/me", headers=chat.auth)).json()
        uid = uuid.UUID(me["id"])
        async with AsyncSessionLocal.begin() as db:
            for idx in range(5):
                db.add(StoredFile(
                    user_id=uid,
                    storage_key=f"local:chat/{uid.hex}/tie_{idx}",
                    filename="same.txt",
                    mime_type="text/plain",
                    size_bytes=512,
                    origin="chat_document",
                ))

        for sort_key in ("largest", "name"):
            seen: list[str] = []
            for offset, expected_more in ((0, True), (2, True), (4, False)):
                page = await chat.client.get(f"/api/files?sort={sort_key}&limit=2&offset={offset}", headers=chat.auth)
                assert page.status_code == 200
                body = page.json()
                assert body["total"] == 5
                assert body["has_more"] is expected_more
                seen.extend(item["id"] for item in body["items"])
            assert len(seen) == 5 and len(set(seen)) == 5
