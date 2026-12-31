"""All database changes roll back. Storage is limited to a temp directory and fake S3."""
import uuid
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.database import engine
from app.db.models import User, Document, AttachmentCleanupJob
from app.db.storage_migrations import ensure_user_cleanup_trigger
from app.services import attachment_storage as storage
from app.services.attachment_cleanup import _remove_cleanup_jobs


async def test_delete_user_cleanup(monkeypatch, tmp_path):
    uid, other = uuid.uuid4(), uuid.uuid4()
    local = storage.user_storage_key(uid, "chat")
    remote = storage.user_storage_key(uid, "documents")
    keep = storage.user_storage_key(other, "documents")
    legacy = "local:documents/" + uuid.uuid4().hex
    shared = "local:documents/" + uuid.uuid4().hex
    marker = "user-prefix:" + uid.hex
    monkeypatch.setattr(storage.settings, "PRIVATE_UPLOADS_DIR", tmp_path)
    monkeypatch.setattr(storage.settings, "STORAGE_DRIVER", "s3")
    for key in [local, keep, legacy[6:], shared[6:]]:
        path = tmp_path / key
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(b"test")
    objects = {remote, keep}
    offline = True

    def s3(operation, **kwargs):
        if operation == "list_objects_v2":
            assert kwargs["Prefix"] == f"users/{uid.hex}/"
            return {"Contents": [{"Key": remote}, {"Key": keep}]}
        assert operation == "delete_object"
        if offline:
            raise storage.AttachmentStorageError("temporary outage")
        objects.remove(kwargs["Key"])

    monkeypatch.setattr(storage, "_call_s3", s3)
    async with engine.connect() as conn:
        await ensure_user_cleanup_trigger(conn)
        async with AsyncSession(conn, join_transaction_mode="create_savepoint") as db:
            for user in [uid, other]:
                db.add(User(id=user, email=f"{user}@example.com", password_hash="test"))
            await db.flush()
            for owner, key in [(uid, legacy), (uid, shared), (other, shared)]:
                db.add(Document(user_id=owner, storage_key=key, filename="test", file_type="txt"))
            await db.flush()
            jobs = select(AttachmentCleanupJob.storage_key).where(
                AttachmentCleanupJob.storage_key.in_([legacy, shared, marker]))
            async with db.begin_nested() as savepoint:
                await db.execute(delete(User).where(User.id == uid))
                assert set(await db.scalars(jobs)) == {legacy, shared, marker}
                await savepoint.rollback()
            assert not list(await db.scalars(jobs))
            await db.execute(delete(User).where(User.id == uid))
            assert await _remove_cleanup_jobs(db, list(await db.scalars(jobs))) == {legacy, shared}
            assert not (tmp_path / legacy[6:]).exists()
            assert (tmp_path / shared[6:]).exists()
            assert not (tmp_path / local).exists()
            assert (tmp_path / keep).exists()
            offline = False
            assert await _remove_cleanup_jobs(db, [marker]) == {marker}
            assert objects == {keep}
        await conn.rollback()
