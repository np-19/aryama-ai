import json
import uuid
from io import BytesIO
from unittest.mock import AsyncMock
from urllib.parse import parse_qs, urlsplit

import pytest
from pydantic import ValidationError

from app.core.config import Settings, settings
from app.db.guest_sessions import get_guest_session
from app.services import attachment_storage as storage
from test_versions import open_chat


PNG = bytes.fromhex('89504e470d0a1a0a')


LEGACY = dict(R2_ACCOUNT_ID="a" * 32, R2_BUCKET_NAME="aryama-test",
              R2_ACCESS_KEY_ID="test-access", R2_SECRET_ACCESS_KEY="test-secret")
S3 = dict(STORAGE_DRIVER="s3", S3_BUCKET="aryama-test", S3_REGION="us-west-2",
          S3_ACCESS_KEY_ID="test-access", S3_SECRET_ACCESS_KEY="test-secret")


@pytest.fixture(autouse=True)
def isolate_storage_environment(monkeypatch):
    # _env_file=None skips dotenv files but still reads process variables.
    for name in Settings.model_fields:
        if name == "STORAGE_DRIVER" or name.startswith(("S3_", "R2_")):
            monkeypatch.delenv(name, raising=False)


@pytest.mark.parametrize("options", [
    {"STORAGE_DRIVER": "unknown"}, {"R2_ACCOUNT_ID": "a" * 32},
    {**LEGACY, "R2_ACCOUNT_ID": "bad"}, {"S3_BUCKET": "unused"},
    {**S3, "S3_SECRET_ACCESS_KEY": ""}, {**S3, "S3_REGION": "auto"},
    {**S3, "S3_ENDPOINT_URL": "ftp://example.org"},
    {**S3, "S3_ENDPOINT_URL": "https://user:password@example.org"},
])
def test_invalid_storage(options):
    with pytest.raises(ValidationError):
        Settings(_env_file=None, GEMINI_API_KEY="test", **options)


@pytest.mark.parametrize("endpoint,style,host,path", [
    ("", "auto", "aryama-test.s3.amazonaws.com", "/chat/"),
    ("https://s3.us-west-2.amazonaws.com", "virtual", "aryama-test.s3.us-west-2.amazonaws.com", "/chat/"),
    ("http://localhost:9000", "path", "localhost:9000", "/aryama-test/chat/"),
    ("https://objects.example.org", "virtual", "aryama-test.objects.example.org", "/chat/"),
])
async def test_s3_signed_urls(monkeypatch, endpoint, style, host, path):
    config = Settings(_env_file=None, GEMINI_API_KEY="test", **S3,
                      S3_ENDPOINT_URL=endpoint, S3_ADDRESSING_STYLE=style)
    monkeypatch.setattr(storage, "settings", config)
    key = "chat/" + "a" * 32
    url = urlsplit(await storage.download_url(key))
    assert url.netloc == host
    assert url.path == path + "a" * 32
    assert "/us-west-2/s3/" in parse_qs(url.query)["X-Amz-Credential"][0]
    assert storage.split_storage_key("r2:" + key) == ("s3", key)
    assert storage.split_storage_key("s3:" + key) == ("s3", key)


async def test_local_override_preserves_remote_cleanup(monkeypatch, tmp_path):
    config = Settings(_env_file=None, GEMINI_API_KEY="test", **LEGACY,
                      STORAGE_DRIVER="local", PRIVATE_UPLOADS_DIR=tmp_path)
    monkeypatch.setattr(storage, "settings", config)
    item = await storage.save_attachment("text", b"body")
    assert item["storage_key"].startswith("local:")
    assert await storage.read_attachment(item) == b"body"
    remote = "r2:chat/" + "b" * 32
    assert await storage.delete_stored_attachments([remote, item["storage_key"]]) == {item["storage_key"]}


def session_event(response):
    assert response.status_code == 200, response.text
    return next(json.loads(line[6:]) for line in response.text.splitlines()
                if line.startswith('data: ') and '"session_init"' in line)


@pytest.mark.asyncio
async def test_signed_attachments_are_linked_private_and_deleted(monkeypatch, tmp_path):
    config = Settings(_env_file=None, GEMINI_API_KEY="test", **LEGACY)
    monkeypatch.setattr(storage, "settings", config)
    monkeypatch.setattr(config, 'PRIVATE_UPLOADS_DIR', tmp_path)
    monkeypatch.setattr('app.services.document_ingest.get_embeddings_batch', AsyncMock(return_value=[None]))
    real_s3 = storage._call_s3
    objects = {}
    fail_delete = False

    def mock_objects(operation, **kwargs):
        if operation == 'generate_presigned_url':
            return real_s3(operation, **kwargs)
        assert kwargs['Bucket'] == 'aryama-test'
        key = kwargs['Key']
        if operation == 'put_object':
            if hasattr(kwargs['Body'], 'read'):
                kwargs['Body'] = kwargs['Body'].read()
            objects[key] = kwargs
        elif operation == 'delete_object':
            if fail_delete:
                raise storage.AttachmentStorageError('temporary outage')
            objects.pop(key, None)
        elif operation == 'get_object':
            return {'Body': BytesIO(objects[key]['Body'])}

    monkeypatch.setattr(storage, '_call_s3', mock_objects)

    async with open_chat() as chat:
        res = await chat.client.post('/api/chat/stream', headers=chat.auth, data={'prompt': 'Review'},
                                     files={'images': ('preview.png', PNG, 'image/png'),
                                            'files': ('notes.txt', b'Important notes', 'text/plain')})
        event = session_event(res)
        chat.sid = event['session_id']
        image, document = event['attachments']
        assert all('storage_key' not in item and item['download_path'] for item in (image, document))
        assert {item['Body'] for item in objects.values()} == {PNG, b'Important notes'}
        doc_put = next(item for item in objects.values() if item['Body'] == b'Important notes')
        assert doc_put['ContentType'] == 'application/octet-stream'
        assert doc_put['ContentDisposition'].startswith('attachment;')

        result = await chat.client.get(document['download_path'], headers=chat.auth)
        assert result.status_code == 200
        url = urlsplit(result.json()['url'])
        assert url.netloc == f'{config.R2_ACCOUNT_ID}.r2.cloudflarestorage.com'
        assert url.path == f'/aryama-test/{doc_put["Key"]}'
        assert parse_qs(url.query)['X-Amz-Expires'] == ['300']
        other = await chat.client.post('/api/auth/register', json={
            'email': f'other_{uuid.uuid4().hex}@example.com', 'password': 'Password123!'
        })
        other_auth = {'Authorization': f'Bearer {other.json()["access_token"]}'}
        assert (await chat.client.get(document['download_path'], headers=other_auth)).status_code == 404

        edited = await chat.send('Review again', 'Edited', truncate_from_message_id=event['user_message_id'])
        edited_metadata = edited[0]['metadata']['attachments']
        assert [item['id'] for item in edited_metadata] == [image['id'], document['id']]
        assert edited_metadata[0]['download_path'] != image['download_path']
        assert 'Important notes' in chat.provider.seen

        deleted = await chat.client.delete(f'/api/chat/sessions/{chat.sid}', headers=chat.auth)
        assert deleted.status_code == 200, deleted.text
        assert not objects
        assert (await chat.client.get(document['download_path'], headers=chat.auth)).status_code == 404

        space = await chat.client.post('/api/spaces', headers=chat.auth, json={'name': 'Storage test'})
        assert space.status_code == 200, space.text
        files_path = f'/api/spaces/{space.json()["id"]}/files'
        added = await chat.client.post(files_path, headers=chat.auth,
                                       files={'file': ('space.txt', b'Space notes', 'text/plain')})
        assert added.status_code == 202, added.text
        assert added.json()["uploaded"][0]["status"] == "QUEUED"
        assert next(iter(objects.values()))['Body'] == b'Space notes'
        fail_delete = True
        removed = await chat.client.delete(f'{files_path}/{added.json()["id"]}', headers=chat.auth)
        assert removed.status_code == 200, removed.text
        assert objects

        from app.services.attachment_cleanup import clean_queued_attachments
        fail_delete = False
        await clean_queued_attachments()
        assert not objects


@pytest.mark.asyncio
async def test_guest_image_is_private_local_and_document_retains_only_text(monkeypatch, tmp_path):
    monkeypatch.setattr(settings, 'STORAGE_DRIVER', 's3')
    monkeypatch.setattr(settings, 'PRIVATE_UPLOADS_DIR', tmp_path)
    async with open_chat() as chat:
        chat.client.cookies.clear()
        res = await chat.client.post('/api/chat/stream', data={'prompt': 'Review'},
                                     files={'images': ('preview.png', PNG, 'image/png'),
                                            'files': ('notes.txt', b'Guest notes', 'text/plain')})
        event = session_event(res)
        image, document = event['attachments']
        assert 'download_path' not in document
        response = await chat.client.get(image['download_path'])
        assert response.status_code == 200
        assert response.content == PNG
        assert response.headers['content-type'] == 'image/png'
        guest = await get_guest_session(event['session_id'])
        assert 'Guest notes' in guest['messages'][0]['content']
        assert 'storage_key' not in guest['messages'][0]['metadata']['attachments'][1]
        image_file = next(tmp_path.glob('chat/*'))
        assert image_file.is_file()
        deleted = await chat.client.delete(f'/api/chat/sessions/{event["session_id"]}')
        assert deleted.status_code == 200, deleted.text
        assert not image_file.exists()
        assert (await chat.client.get(image['download_path'])).status_code == 404


@pytest.mark.parametrize("remote", [False, True])
async def test_document_streaming_and_cleanup(monkeypatch, tmp_path, remote):
    import hashlib

    payload = b"binary" * 400_000

    class Bounded(BytesIO):
        def read(self, size=-1):
            assert 0 < size <= 1024 * 1024
            return super().read(size)

    def fake_s3(operation, **kwargs):
        if operation == "put_object":
            assert kwargs["ContentLength"] == len(payload)
            assert kwargs["Body"].tell() == 0
            assert b"".join(iter(lambda: kwargs["Body"].read(65536), b"")) == payload
        else:
            assert operation == "get_object"
            return {"Body": Bounded(payload)}

    monkeypatch.setattr(settings, "STORAGE_DRIVER", "s3" if remote else "local")
    monkeypatch.setattr(settings, "PRIVATE_UPLOADS_DIR", tmp_path)
    monkeypatch.setattr(storage, "_call_s3", fake_s3)
    key, digest = await storage.store_document("notes.pdf", Bounded(payload))
    assert key.startswith("s3:" if remote else "local:")
    assert digest == hashlib.sha256(payload).hexdigest()
    with pytest.raises(RuntimeError, match="parse failure"):
        async with storage.document_path(key) as path:
            assert path.read_bytes() == payload
            raise RuntimeError("parse failure")
    assert path.exists() is (not remote)


async def test_space_limit_includes_all_files_without_reading_oversized_body(monkeypatch):
    from types import SimpleNamespace
    from fastapi import HTTPException
    from app.api import space_files

    limit = 150 * 1024 * 1024
    assert space_files.MAX_UPLOAD_FILE_BYTES == limit
    monkeypatch.setattr(space_files, "_get_owned_space", AsyncMock(return_value=SimpleNamespace(id=uuid.uuid4())))
    stage = AsyncMock()
    monkeypatch.setattr(space_files, "stage_space_file", stage)
    for sizes in ([limit + 1], [limit, 1]):
        files = [SimpleNamespace(filename="file.pdf", size=size) for size in sizes]
        with pytest.raises(HTTPException) as error:
            await space_files.upload_space_file(
                str(uuid.uuid4()), file=None, files=files, current_user=SimpleNamespace(id=uuid.uuid4()), db=AsyncMock(),
            )
        assert error.value.status_code == 413
    stage.assert_not_awaited()
