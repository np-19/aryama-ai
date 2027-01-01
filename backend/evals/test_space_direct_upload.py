from datetime import datetime, timedelta, timezone
from uuid import UUID, uuid4
from unittest.mock import AsyncMock

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy import delete

from app.api import space_files
from app.db.database import AsyncSessionLocal
from app.db.models import Document, Space, SpaceFileUpload, StoredFile, User
from app.services import attachment_cleanup
from app.services.attachment_storage import AttachmentStorageError
from app.services.storage_quota import StorageQuotaError


@pytest.fixture
async def direct_upload(monkeypatch):
    async with AsyncSessionLocal.begin() as db:
        user = User(email=f"{uuid4()}@example.com", password_hash="test")
        db.add(user)
        await db.flush()
        space = Space(user_id=user.id, name="Direct upload")
        db.add(space)
        await db.flush()
        user_id, space_id = user.id, space.id

    app = FastAPI()
    app.include_router(space_files.router)
    app.dependency_overrides[space_files.get_current_user] = lambda: user
    monkeypatch.setattr(space_files.settings, "STORAGE_DRIVER", "s3")
    signer = AsyncMock(return_value=("https://objects.example/upload", {"If-None-Match": "*"}))
    head = AsyncMock(return_value=3)
    enqueue = AsyncMock(return_value=False)
    monkeypatch.setattr(space_files, "presign_space_upload", signer)
    monkeypatch.setattr(space_files, "space_upload_size", head)
    monkeypatch.setattr(space_files, "enqueue_file_index", enqueue)
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        try:
            yield client, f"/{space_id}/files/uploads", signer, head, enqueue, user_id
        finally:
            async with AsyncSessionLocal.begin() as db:
                await db.execute(delete(SpaceFileUpload).where(SpaceFileUpload.space_id == space_id))
                await db.execute(delete(User).where(User.id == user_id))


async def test_direct_completion_retries_without_duplicate_file(direct_upload):
    client, path, _, head, enqueue, user_id = direct_upload
    result = await client.post(path, json={"filename": "notes.txt", "size": 3})
    assert result.status_code == 200
    upload_id = result.json()["id"]
    complete = f"{path}/{upload_id}/complete"
    head.side_effect = AttachmentStorageError()
    assert (await client.post(complete)).status_code == 503
    enqueue.assert_not_awaited()
    head.side_effect = None
    first = await client.post(complete)
    second = await client.post(complete)
    assert first.status_code == second.status_code == 202
    assert first.json() == second.json()
    assert head.await_count == 2
    async with AsyncSessionLocal() as db:
        doc = await db.get(Document, UUID(upload_id))
        assert doc.storage_key == f"s3:users/{user_id.hex}/documents/{doc.id.hex}"
        assert str(doc.source_id) == first.json()["source_id"]
        sf = await db.get(StoredFile, doc.id)
        assert sf is not None and sf.size_bytes == 3


async def test_direct_upload_checks_limits_size_scope_and_expiry(direct_upload):
    client, path, signer, head, enqueue, _ = direct_upload
    assert (await client.post(path, json={"filename": "notes.txt", "size": 101 * 1024**2})).status_code == 413
    signer.assert_not_awaited()
    result = await client.post(path, json={"filename": "notes.txt", "size": 3})
    upload_id = result.json()["id"]
    complete = f"{path}/{upload_id}/complete"
    assert (await client.post(f"/{uuid4()}/files/uploads/{upload_id}/complete")).status_code == 404
    head.assert_not_awaited()
    head.side_effect = FileNotFoundError()
    assert (await client.post(complete)).status_code == 409
    head.side_effect = None
    head.return_value = 4
    assert (await client.post(complete)).status_code == 400
    async with AsyncSessionLocal.begin() as db:
        upload = await db.get(SpaceFileUpload, UUID(upload_id))
        upload.expires_at = datetime.now(timezone.utc) - timedelta(seconds=1)
    assert (await client.post(complete)).status_code == 410
    enqueue.assert_not_awaited()


async def test_direct_upload_duplicate_hash_and_quota(direct_upload):
    client, path, signer, _, _, user_id = direct_upload
    digest = "a" * 64
    first = await client.post(path, json={"filename": "notes.txt", "size": 3, "sha256": digest})
    assert first.status_code == 200
    assert (await client.post(f"{path}/{first.json()['id']}/complete")).status_code == 202

    dup = await client.post(path, json={"filename": "copy.txt", "size": 3, "sha256": digest})
    assert dup.status_code == 409

    async with AsyncSessionLocal.begin() as db:
        user = await db.get(User, user_id)
        user.storage_quota_bytes = 5
    with pytest.raises(StorageQuotaError) as exc:
        await client.post(path, json={"filename": "over.txt", "size": 3})
    assert exc.value.reason == "bytes"
    assert signer.await_count == 1


async def test_local_upload_negotiates_existing_multipart_route(direct_upload, monkeypatch):
    client, path, signer, _, _, _ = direct_upload
    monkeypatch.setattr(space_files.settings, "STORAGE_DRIVER", "local")
    result = await client.post(path, json={"filename": "notes.txt", "size": 3})
    assert result.json() == {"mode": "multipart"}
    signer.assert_not_awaited()


async def test_expiration_cleans_up_only_unconfirmed_objects(direct_upload, monkeypatch):
    client, path, _, _, _, user_id = direct_upload
    pending = await client.post(path, json={"filename": "abandoned.txt", "size": 3})
    finished = await client.post(path, json={"filename": "finished.txt", "size": 3})
    pending_id, finished_id = (UUID(result.json()["id"]) for result in (pending, finished))
    assert (await client.post(f"{path}/{finished_id}/complete")).status_code == 202
    async with AsyncSessionLocal.begin() as db:
        for upload_id in (pending_id, finished_id):
            upload = await db.get(SpaceFileUpload, upload_id)
            upload.expires_at = datetime.now(timezone.utc) - timedelta(seconds=1)

    cleanup = AsyncMock()
    monkeypatch.setattr(attachment_cleanup, "queue_attachment_cleanup", cleanup)
    await attachment_cleanup.expire_space_file_uploads()
    assert cleanup.await_args.args[1] == [f"s3:users/{user_id.hex}/documents/{pending_id.hex}"]
    async with AsyncSessionLocal() as db:
        assert await db.get(SpaceFileUpload, pending_id) is None
        assert await db.get(SpaceFileUpload, finished_id) is None
        assert await db.get(Document, finished_id) is not None


@pytest.mark.parametrize("limit", ["bytes", "count"])
async def test_quota_conversion_between_statements(direct_upload, monkeypatch, limit):
    from app.services import storage_quota as quota
    client, path, _, _, _, uid = direct_upload
    upload = (await client.post(path, json={"filename": "quota.txt", "size": 3})).json()
    if limit == "bytes":
        async with AsyncSessionLocal.begin() as editor:
            (await editor.get(User, uid)).storage_quota_bytes = 3
    else:
        monkeypatch.setattr(quota.settings, "DEFAULT_USER_MAX_FILES", 1)
    async with AsyncSessionLocal() as db:
        execute = db.execute
        converted = False
        async def convert_after_ledger_read(stmt, *args, **kwargs):
            nonlocal converted
            result = await execute(stmt, *args, **kwargs)
            if "stored_files" in str(stmt) and not converted:
                converted = True
                response = await client.post(f"{path}/{upload['id']}/complete")
                assert response.status_code == 202
            return result
        monkeypatch.setattr(db, "execute", convert_after_ledger_read)
        with pytest.raises(StorageQuotaError) as failure:
            await quota.assert_storage_quota(db, uid, add_bytes=1)
        assert converted and failure.value.reason == limit
