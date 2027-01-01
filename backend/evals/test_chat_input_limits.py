from io import BytesIO
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock
from uuid import uuid4

import httpx
import pytest
from fastapi import FastAPI, File, HTTPException, UploadFile

from app.services import attachment_storage, chat_input_limits, chat_uploads

USER = SimpleNamespace(id=uuid4())


@pytest.fixture(autouse=True)
def disable_ocr(monkeypatch):
    monkeypatch.setattr(chat_uploads, "create_gemini_ocr", lambda **kwargs: None)


async def test_body_limit_covers_declared_and_streaming_multipart(monkeypatch):
    monkeypatch.setattr(chat_input_limits, "MAX_CHAT_BODY_BYTES", 128)
    app = FastAPI()
    app.add_middleware(chat_input_limits.ChatBodyLimitMiddleware)
    handle = Mock()

    @app.post("/api/chat/stream")
    async def stream(file: UploadFile = File(...)):
        handle()
        return {"size": file.size}

    async def parts():
        yield b"--f\r\nContent-Disposition: form-data; name=\"file\"; filename=\"a.txt\"\r\n\r\n"
        yield b"x" * 64
        yield b"\r\n--f--\r\n"

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        assert (await client.post("/api/chat/stream", content=b"", headers={"Content-Length": "129"})).status_code == 413
        response = await client.post("/api/chat/stream", content=parts(), headers={
            "Content-Type": "multipart/form-data; boundary=f",
        })
        assert response.status_code == 413
        handle.assert_not_called()


async def test_uploads_respect_exact_aggregate_and_rewind_documents(monkeypatch):
    monkeypatch.setattr(chat_uploads, "MAX_CHAT_ATTACHMENT_BYTES", 8)
    image = UploadFile(BytesIO(b"1234"), filename="a.png", size=4)
    doc = UploadFile(BytesIO(b"abcd"), filename="a.txt")
    prompt, _, images, docs, _ = await chat_uploads._read_uploads(USER, "read", [image], [doc], False)
    assert len(images[0]["bytes"]) == 4
    assert "abcd" in prompt and prompt.endswith("read")
    assert docs[0].size == 4 and await docs[0].upload.read(4) == b"abcd"
    with pytest.raises(HTTPException, match="64 MiB"):
        await chat_uploads._read_uploads(
            USER, "read", [], [UploadFile(BytesIO(b"x" * 9), filename="a.txt")], False,
        )


async def test_known_budget_rejected_before_read_and_raw_prompt_bounded(monkeypatch):
    monkeypatch.setattr(chat_uploads, "MAX_CHAT_ATTACHMENT_BYTES", 8)
    read = AsyncMock()
    uploads = [SimpleNamespace(filename="a.txt", size=5, read=read)] * 2
    with pytest.raises(HTTPException) as caught:
        await chat_uploads._read_uploads(USER, "read", [], uploads, False)
    assert caught.value.status_code == 413
    read.assert_not_awaited()
    with pytest.raises(HTTPException, match="32,000"):
        await chat_uploads._read_uploads(USER, "x" * 32_001, [], [], False)


async def test_linked_attachment_shares_budget_and_checks_real_bytes(monkeypatch, tmp_path):
    file_id = uuid4()
    row = SimpleNamespace(
        id=file_id, size_bytes=8, mime_type="text/plain", filename="a.txt", storage_key="local:fixture.txt",
    )
    db = SimpleNamespace(scalars=AsyncMock(return_value=SimpleNamespace(all=lambda: [row])))
    read = AsyncMock()
    monkeypatch.setattr(chat_uploads, "read_attachment", read)
    with pytest.raises(HTTPException, match="64 MiB"):
        await chat_uploads.resolve_existing_attachments(db, USER.id, [str(file_id)], "read", [], None, remaining_bytes=7)
    read.assert_not_awaited()

    monkeypatch.setattr(attachment_storage.settings, "PRIVATE_UPLOADS_DIR", tmp_path)
    monkeypatch.setattr(chat_uploads, "read_attachment", attachment_storage.read_attachment)
    # Use a normal stored-object key.
    key = f"users/{USER.id.hex}/documents/{file_id.hex}"
    file = tmp_path / key
    file.parent.mkdir(parents=True)
    file.write_bytes(b"123456789")
    row.storage_key = f"local:{key}"
    with pytest.raises(HTTPException, match="remaining attachment budget"):
        await chat_uploads.resolve_existing_attachments(db, USER.id, [str(file_id)], "read", [], None, remaining_bytes=8)


async def test_excerpt_and_model_budget_preserve_user_prompt():
    uploads = [UploadFile(BytesIO(b"x" * 20_000), filename=f"{i}.txt") for i in range(5)]
    prompt, _, _, _, _ = await chat_uploads._read_uploads(USER, "keep this question", [], uploads, False)
    assert len(prompt) <= chat_input_limits.MAX_ATTACHMENT_CONTEXT_CHARS + len("\n\nkeep this question")
    assert "Attachment previews truncated" in prompt and prompt.endswith("keep this question")
    model = SimpleNamespace(context_window=2_000)
    chat_input_limits.validate_chat_input("hello", 1, model)
    with pytest.raises(HTTPException, match="too large for this model"):
        chat_input_limits.validate_chat_input("hello", 2, model)


async def test_large_spooled_text_upload_only_reads_the_preview(tmp_path):
    file = tmp_path / "large.txt"
    limit = chat_input_limits.MAX_CHAT_FILE_BYTES
    with file.open("w+b") as spool:
        spool.write(b"example " * 8_000)
        spool.truncate(limit)
        spool.seek(0)
        upload = UploadFile(spool, size=limit, filename="large.txt")
        read = AsyncMock(wraps=upload.read)
        upload.read = read
        prompt, _, _, documents, _ = await chat_uploads._read_uploads(USER, "read", [], [upload], False)
        assert documents[0].size == limit
        assert documents[0].upload is upload
        assert "Preview truncated" in prompt and prompt.endswith("read")
        read.assert_awaited_once_with(4 * (chat_input_limits.MAX_ATTACHMENT_PREVIEW_CHARS + 1))
        assert spool.tell() == 0
