import json
import uuid
from io import BytesIO
from unittest.mock import AsyncMock
from urllib.parse import parse_qs, urlsplit

import pytest
from pydantic import SecretStr

from app.core.config import settings
from app.db.mongo import get_guest_session
from app.services import attachment_storage as storage
from test_versions import open_chat


PNG = bytes.fromhex('89504e470d0a1a0a')


def session_event(response):
    assert response.status_code == 200, response.text
    return next(json.loads(line[6:]) for line in response.text.splitlines()
                if line.startswith('data: ') and '"session_init"' in line)


@pytest.mark.asyncio
async def test_signed_attachments_are_linked_private_and_deleted(monkeypatch, tmp_path):
    monkeypatch.setattr(settings, 'R2_ACCOUNT_ID', 'a' * 32)
    monkeypatch.setattr(settings, 'R2_BUCKET_NAME', 'aryama-test')
    monkeypatch.setattr(settings, 'R2_ACCESS_KEY_ID', 'test-access-key')
    monkeypatch.setattr(settings, 'R2_SECRET_ACCESS_KEY', SecretStr('test-secret'))
    monkeypatch.setattr(settings, 'PRIVATE_UPLOADS_DIR', tmp_path)
    monkeypatch.setattr('app.services.document_ingest.get_embeddings_batch', AsyncMock(return_value=[None]))
    real_r2 = storage._call_r2
    objects = {}
    fail_delete = False

    def mock_objects(operation, **kwargs):
        if operation == 'generate_presigned_url':
            return real_r2(operation, **kwargs)
        assert kwargs['Bucket'] == 'aryama-test'
        key = kwargs['Key']
        if operation == 'put_object':
            objects[key] = kwargs
        elif operation == 'delete_object':
            if fail_delete:
                raise storage.AttachmentStorageError('temporary outage')
            objects.pop(key, None)
        elif operation == 'get_object':
            return {'Body': BytesIO(objects[key]['Body'])}

    monkeypatch.setattr(storage, '_call_r2', mock_objects)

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
        assert url.netloc == f'{settings.R2_ACCOUNT_ID}.r2.cloudflarestorage.com'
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
    monkeypatch.setattr(settings, 'R2_BUCKET_NAME', 'aryama-test')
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
