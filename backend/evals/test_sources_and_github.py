"""Tests for Space Sources, GitHub App utilities, AES-GCM credential parity, URL crawler, and tools."""
import base64
import hashlib
import hmac
import json
from unittest.mock import patch
import httpx
import jwt
import pytest
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.hazmat.primitives import serialization

from app.core.config import settings
from app.services.document_ingest import chunk_code_or_markdown
from app.services.github_client import (
    create_github_app_jwt,
    parse_github_repo_input,
    verify_webhook_signature,
)
from app.services.github_connections import (
    credential_context_for_connection,
    decrypt_token,
    encrypt_token,
)
from app.services.source_sync import should_index_repo_path
from app.services.url_fetch import crawl_url_source
from app.tools.github_tools import GITHUB_TOOL_NAMES


def test_parse_github_repo_input_variants():
    assert parse_github_repo_input("octocat/hello-world") == {"owner": "octocat", "repo": "hello-world"}
    assert parse_github_repo_input("https://github.com/octocat/hello-world.git") == {
        "owner": "octocat",
        "repo": "hello-world",
    }
    assert parse_github_repo_input("https://github.com/octocat/hello-world/tree/main/src/api") == {
        "owner": "octocat",
        "repo": "hello-world",
        "branch": "main",
        "path_prefix": "src/api",
    }
    assert parse_github_repo_input("https://evil.example/octocat/hello-world") is None
    assert parse_github_repo_input("../etc") is None


def test_github_app_jwt_and_webhook_signature():
    private_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    pem = private_key.private_bytes(
        encoding=serialization.Encoding.PEM,
        format=serialization.PrivateFormat.PKCS8,
        encryption_algorithm=serialization.NoEncryption(),
    ).decode("utf-8")
    pub_pem = private_key.public_key().public_bytes(
        encoding=serialization.Encoding.PEM,
        format=serialization.PublicFormat.SubjectPublicKeyInfo,
    ).decode("utf-8")

    import time
    now = int(time.time())
    token = create_github_app_jwt("12345", pem, now_seconds=now)
    decoded = jwt.decode(token, pub_pem, algorithms=["RS256"])
    assert decoded["iss"] == "12345"
    assert decoded["exp"] == now + 540

    body = b'{"action":"push"}'
    sig = "sha256=" + hmac.new(b"my-webhook-secret", body, hashlib.sha256).hexdigest()
    assert verify_webhook_signature(body, sig, "my-webhook-secret") is True
    assert verify_webhook_signature(body, "sha256=deadbeef", "my-webhook-secret") is False


def test_credential_encryption_roundtrip_and_aad_format():
    test_key = base64.b64encode(b"0123456789abcdef0123456789abcdef").decode("ascii")
    aad = credential_context_for_connection("conn-1", "user-1", "github", "https://api.github.com")
    assert aad == b'["user-1", "conn-1", "github", "https://api.github.com"]'

    with patch.object(settings, "INTEGRATIONS_ENCRYPTION_KEY", type(settings.INTEGRATIONS_ENCRYPTION_KEY)(test_key)):
        enc = encrypt_token("conn-1", "user-1", "github", "https://api.github.com", "ghs_secret_token")
        dec = decrypt_token("conn-1", "user-1", "github", "https://api.github.com", enc)
        assert dec == "ghs_secret_token"


def test_should_index_repo_path():
    assert should_index_repo_path("src/app.ts", 1024, "src") is True
    assert should_index_repo_path("node_modules/pkg/index.js", 100) is False
    assert should_index_repo_path("package-lock.json", 100) is False
    assert should_index_repo_path("assets/logo.png", 100) is False
    assert should_index_repo_path("docs/guide.md", 100, "src") is False


def test_chunk_code_or_markdown_preserves_line_ranges():
    lines = [f"line {i}: value = {i}" for i in range(1, 30)]
    chunks = chunk_code_or_markdown("\n".join(lines), path="src/main.py", max_chars=450, overlap_lines=2)
    assert len(chunks) >= 2
    assert chunks[0]["start_line"] == 1
    assert chunks[0]["chunk_text"].startswith("File: src/main.py (L1-")


@pytest.mark.asyncio
async def test_crawl_url_source_docs_prefix():
    pages_map = {
        "https://docs.example.com/guide/": (
            "<html><head><title>Guide Home</title></head><body>"
            "<p>Welcome to the guide documentation.</p>"
            "<a href='/guide/install'>Install</a>"
            "<a href='/blog/news'>Blog</a>"
            "</body></html>"
        ),
        "https://docs.example.com/guide/install": (
            "<html><head><title>Install</title></head><body>"
            "<p>Run pip install aryama to get started.</p>"
            "</body></html>"
        ),
    }

    def handler(request: httpx.Request) -> httpx.Response:
        html_body = pages_map.get(str(request.url))
        if html_body is None:
            return httpx.Response(404, text="Not found")
        return httpx.Response(200, text=html_body, headers={"content-type": "text/html"})

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        pages = await crawl_url_source(
            "https://docs.example.com/guide/",
            mode="docs_prefix",
            max_pages=5,
            validate_url=lambda u: u,
            client=client,
        )

    assert len(pages) == 2
    assert pages[0]["url"] == "https://docs.example.com/guide/"
    assert pages[1]["url"] == "https://docs.example.com/guide/install"


def test_github_tools_registered_in_registry():
    from app.orchestrator.registry import tool_registry
    import app.tools.github_tools  # noqa: F401

    for name in GITHUB_TOOL_NAMES:
        assert tool_registry.get_tool(name) is not None


@pytest.mark.asyncio
async def test_github_read_file_and_list_tree_scoped(tmp_path, monkeypatch):
    import io
    import tarfile
    from types import SimpleNamespace
    from unittest.mock import AsyncMock, MagicMock
    from app.services import github_snapshot
    from app.tools.github_tools import repo_list_files, repo_read_file

    monkeypatch.setattr(github_snapshot, "SNAPSHOT_CACHE_DIR", tmp_path)
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w:gz") as tf:
        for name, body in [("octocat-hello-abc1234/src/app.py", b"line1\nline2\nline3\nline4"), ("octocat-hello-abc1234/README.md", b"# Hello")]:
            info = tarfile.TarInfo(name)
            info.size = len(body)
            tf.addfile(info, io.BytesIO(body))

    fake_source = SimpleNamespace(
        id="src-1",
        connection_id=None,
        kind="github_repo",
        status="ready",
        config={"owner": "octocat", "repo": "hello", "branch": "main", "path_prefix": "src"},
    )
    fake_scalars = MagicMock()
    fake_scalars.all.return_value = [fake_source]
    fake_db = MagicMock()
    fake_db.scalars = AsyncMock(return_value=fake_scalars)

    fake_client = MagicMock()
    fake_client.get_repo = AsyncMock(return_value={"default_branch": "main", "private": False})
    fake_client.get_branch_head_sha = AsyncMock(return_value="abc1234")
    fake_client.download_tarball = AsyncMock(return_value=buf.getvalue())

    tree_res = await repo_list_files(
        db=fake_db,
        user_id="00000000-0000-0000-0000-000000000001",
        space_id="00000000-0000-0000-0000-000000000002",
        github_client=fake_client,
    )
    assert tree_res["repo"] == "octocat/hello"
    assert [e["path"] for e in tree_res["entries"]] == ["src/app.py"]

    file_res = await repo_read_file(
        path="src/app.py",
        start_line=2,
        end_line=3,
        db=fake_db,
        user_id="00000000-0000-0000-0000-000000000001",
        space_id="00000000-0000-0000-0000-000000000002",
        github_client=fake_client,
    )
    assert file_res["content"] == "2: line2\n3: line3"
    assert file_res["url"] == "https://github.com/octocat/hello/blob/abc1234/src/app.py#L2-L3"

    bad_path = await repo_read_file(
        path="../secret",
        db=fake_db,
        user_id="00000000-0000-0000-0000-000000000001",
        space_id="00000000-0000-0000-0000-000000000002",
        github_client=fake_client,
    )
    assert "Invalid repository file path" in bad_path["error"]

    unattached = await repo_read_file(
        path="src/app.py",
        repo="other/repo",
        db=fake_db,
        user_id="00000000-0000-0000-0000-000000000001",
        space_id="00000000-0000-0000-0000-000000000002",
        github_client=fake_client,
    )
    assert "not attached" in unattached["error"]


@pytest.mark.asyncio
async def test_parse_and_fetch_github_blob_and_pagination():
    from app.services.github_client import GitHubClient
    from app.services.github_config import read_github_config
    from app.services.github_url import fetch_github_url_async, parse_github_url

    parsed = parse_github_url("https://github.com/org/repo/blob/main/src/app.py#L10-L20")
    assert parsed is not None
    assert (parsed.owner, parsed.repo, parsed.kind, parsed.ref, parsed.path, parsed.line_start, parsed.line_end) == (
        "org", "repo", "blob", "main", "src/app.py", 10, 20,
    )

    def handler(req: httpx.Request) -> httpx.Response:
        if req.url.path == "/repos/org/repo/contents/src/app.py":
            return httpx.Response(200, text="\n".join(f"line {i}" for i in range(1, 30)))
        if req.url.path == "/user/installations/99/repositories":
            page = req.url.params.get("page")
            if page == "1":
                return httpx.Response(200, json={"repositories": [
                    {"name": f"r{i}", "full_name": f"org/r{i}", "owner": {"login": "org"}, "html_url": f"https://github.com/org/r{i}"}
                    for i in range(100)
                ]})
            return httpx.Response(200, json={"repositories": [
                {"name": "r100", "full_name": "org/r100", "owner": {"login": "org"}, "html_url": "https://github.com/org/r100"}
            ]})
        return httpx.Response(404)

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        fetched = await fetch_github_url_async("https://github.com/org/repo/blob/main/src/app.py#L12-L14", client=client)
        assert fetched is not None and fetched["engine"] == "github-api"
        assert "12: line 12" in fetched["content"]

    gh = GitHubClient(read_github_config(), httpx.MockTransport(handler))
    repos = await gh.list_installation_repos("tok", "99")
    assert len(repos) == 101 and repos[-1]["repo"] == "r100"


@pytest.mark.asyncio
async def test_enqueue_and_retry_source_sync_task_uses_ts_envelope():
    import json
    from unittest.mock import patch
    from app.core import queue

    pushed = []
    scheduled = []

    class FakeRedis:
        async def lpush(self, name, value):
            pushed.append((name, value))
            return 1

        async def eval(self, script, key_count, processing, delayed, raw, delay_ms, value):
            assert key_count == 2
            scheduled.append((processing, delayed, raw, delay_ms, value))
            return 1

    with patch.object(queue, "get_redis_client", return_value=FakeRedis()):
        ok = await queue.enqueue_source_sync_task({"source_id": "src-1", "user_id": "usr-1"})
        assert ok is True
        q_name, raw_msg = pushed[-1]
        assert q_name == queue.SOURCE_SYNC_QUEUE
        envelope = json.loads(raw_msg)
        assert envelope["task_type"] == "sync_space_source"
        assert envelope["attempts"] == 0
        assert isinstance(envelope["task_id"], str) and len(envelope["task_id"]) > 10
        assert isinstance(envelope["enqueued_at"], float)
        assert envelope["payload"] == {"source_id": "src-1", "user_id": "usr-1"}

        envelope["_queue_raw"] = raw_msg
        await queue.retry_source_sync_task(envelope)
        assert len(pushed) == 1
        processing, delayed, raw, delay_ms, payload = scheduled[-1]
        assert processing == queue.SOURCE_SYNC_PROCESSING
        assert delayed == "source_sync_queue_delayed"
        assert raw == raw_msg
        assert 2500 <= delay_ms <= 5000
        retried = json.loads(payload)
        assert retried["attempts"] == 1
        assert "_attempts" not in retried
        assert retried["task_id"] == envelope["task_id"]


@pytest.mark.asyncio
async def test_delete_connection_updates_space_sources_before_deleting_conn():
    import uuid
    from types import SimpleNamespace
    from unittest.mock import AsyncMock
    from app.api.github import delete_connection

    events = []
    uid = uuid.uuid4()
    cid = uuid.uuid4()
    conn_obj = SimpleNamespace(id=cid, user_id=uid)

    fake_db = AsyncMock()
    fake_db.scalar = AsyncMock(return_value=conn_obj)

    async def fake_execute(stmt, params=None):
        events.append(("execute", str(stmt)))

    async def fake_delete(obj):
        events.append(("delete", obj))

    async def fake_commit():
        events.append(("commit", None))

    fake_db.execute = fake_execute
    fake_db.delete = fake_delete
    fake_db.commit = fake_commit

    res = await delete_connection(
        connection_id=str(cid),
        purge=False,
        current_user=SimpleNamespace(id=uid),
        db=fake_db,
    )
    assert res == {"status": "deleted", "connection_id": str(cid)}
    exec_idx = next(i for i, e in enumerate(events) if e[0] == "execute")
    del_idx = next(i for i, e in enumerate(events) if e[0] == "delete")
    commit_idx = next(i for i, e in enumerate(events) if e[0] == "commit")
    assert exec_idx < del_idx < commit_idx


@pytest.mark.asyncio
async def test_create_space_source_invalid_json_returns_400():
    import uuid
    from types import SimpleNamespace
    from unittest.mock import AsyncMock, patch
    from fastapi import HTTPException
    from app.api.spaces import create_space_source

    uid = uuid.uuid4()
    sid = uuid.uuid4()
    fake_req = AsyncMock()
    fake_req.json = AsyncMock(side_effect=ValueError("bad json"))

    with patch("app.api.space_sources._get_owned_space", AsyncMock(return_value=SimpleNamespace(id=sid))):
        with pytest.raises(HTTPException) as exc_info:
            await create_space_source(
                space_id=str(sid),
                request=fake_req,
                current_user=SimpleNamespace(id=uid),
                db=AsyncMock(),
            )
    assert exc_info.value.status_code == 400


@pytest.mark.asyncio
async def test_file_upload_progress_is_scoped_to_the_owner_and_cleared(monkeypatch):
    import asyncio
    import uuid
    from types import SimpleNamespace
    from unittest.mock import AsyncMock, Mock
    from fastapi import FastAPI, Request
    from app.api import space_files, spaces

    owner, stranger, space_id = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
    upload_id = str(uuid.uuid4())
    db = SimpleNamespace(add=Mock(), flush=AsyncMock(), scalar=AsyncMock(return_value=1), commit=AsyncMock())
    started, finish = asyncio.Event(), asyncio.Event()

    source_id = str(uuid.uuid4())

    async def fake_stage(*args):
        started.set()
        await finish.wait()
        return {"id": str(uuid.uuid4()), "source_id": source_id, "status": "QUEUED"}

    async def get_user(request: Request):
        return SimpleNamespace(id=stranger if request.headers.get("x-test-user") == "stranger" else owner)

    monkeypatch.setattr(space_files, "_get_owned_space", AsyncMock(return_value=SimpleNamespace(id=space_id)))
    monkeypatch.setattr(space_files, "assert_storage_quota", AsyncMock())
    monkeypatch.setattr(space_files, "stage_space_file", fake_stage)
    async def queued(*args):
        assert args == (source_id, str(owner))
        db.commit.assert_awaited_once()
        return True
    enqueue = AsyncMock(side_effect=queued)
    monkeypatch.setattr(space_files, "enqueue_file_index", enqueue)
    app = FastAPI()
    app.include_router(spaces.router, prefix="/api")
    app.dependency_overrides[spaces.get_current_user] = get_user
    app.dependency_overrides[spaces.get_db] = lambda: db
    path = f"/api/spaces/{space_id}/files"
    progress = f"{path}/progress/{upload_id}"
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        upload = asyncio.create_task(client.post(path, params={"upload_id": upload_id}, files={"files": ("scan.pdf", b"%PDF-1.4\n")}))
        try:
            await asyncio.wait_for(started.wait(), 3)
            assert (await client.get(progress)).json() == {"stage": "storing"}
            assert (await client.get(progress, headers={"x-test-user": "stranger"})).json() is None
        finally:
            finish.set()
            result = await upload
            assert result.status_code == 202
            assert result.json()["status"] == "QUEUED"
            enqueue.assert_awaited_once()
        assert (await client.get(progress)).json() is None


@pytest.mark.asyncio
async def test_delete_space_calls_cleanup_session_memories_with_keyword_args():
    import uuid
    from types import SimpleNamespace
    from unittest.mock import AsyncMock, MagicMock, patch
    from app.api.spaces import delete_space

    uid = uuid.uuid4()
    sid = uuid.uuid4()
    sess_id = uuid.uuid4()
    space_obj = SimpleNamespace(id=sid)

    fake_db = AsyncMock()
    fake_db.scalars = AsyncMock(side_effect=[[sess_id], [], []])
    fake_db.delete = AsyncMock()
    fake_db.commit = AsyncMock()

    cleanup_mock = AsyncMock(return_value={})
    with (
        patch("app.api.spaces._get_owned_space", AsyncMock(return_value=space_obj)),
        patch("app.services.memory_service.cleanup_session_memories", cleanup_mock),
        patch("app.core.active_streams.cancel_for_deleted_session", MagicMock()),
        patch("app.api.spaces.delete_stored_attachments", AsyncMock()),
    ):
        res = await delete_space(space_id=str(sid), current_user=SimpleNamespace(id=uid), db=fake_db)

    assert res == {"status": "deleted", "space_id": str(sid)}
    cleanup_mock.assert_awaited_once_with(session_id=sess_id, user_id=uid, db=fake_db, space_id=sid)


@pytest.mark.asyncio
async def test_file_worker_indexes_two_sources_and_publishes_progress(monkeypatch):
    import asyncio

    from app.core.jobs import close_job_queues
    from app.services import file_index
    from test_versions import open_chat

    entered = set()
    both_indexing = asyncio.Event()
    finish = asyncio.Event()
    stopped = asyncio.Event()

    async def parse(_data, _ext, filename, *, on_progress):
        on_progress("extracting", 2, 4)
        entered.add(filename)
        if len(entered) == 2:
            both_indexing.set()
        await finish.wait()
        return {"chunks": [], "total_pages": 4, "ocr_warnings": []}

    monkeypatch.setattr(file_index, "parse_document_bytes", parse)
    monkeypatch.setattr(settings, "SPACE_FILE_INDEX_CONCURRENCY", 2)
    monkeypatch.setattr(settings, "STORAGE_DRIVER", "local")

    async with open_chat() as chat:
        path = "/api/spaces"
        created = await chat.client.post(path, headers=chat.auth, json={"name": "Indexing test"})
        assert created.status_code == 200
        path += f"/{created.json()['id']}"
        uploaded = await chat.client.post(f"{path}/files", headers=chat.auth, files=[
            ("files", ("first.txt", b"first")),
            ("files", ("second.txt", b"second")),
        ])
        assert uploaded.status_code == 202
        worker = asyncio.create_task(file_index.run_file_index_worker(stopped))
        try:
            async with asyncio.timeout(12):
                await both_indexing.wait()
                while True:
                    detail = (await chat.client.get(path, headers=chat.auth)).json()
                    sources = detail["sources"]
                    if all(row["config"].get("index_progress", {}).get("completed") == 2 for row in sources):
                        break
                    await asyncio.sleep(0.1)
                assert len(sources) == 2
                assert {row["status"] for row in sources} == {"syncing"}
                assert {row["config"]["index_progress"]["total"] for row in sources} == {4}
                finish.set()
                while True:
                    detail = (await chat.client.get(path, headers=chat.auth)).json()
                    if all(row["status"] == "ready" for row in detail["sources"]):
                        break
                    await asyncio.sleep(0.1)
                assert {row["total_pages"] for row in detail["files"]} == {4}
                assert all("index_progress" not in row["config"] for row in detail["sources"])
        finally:
            finish.set()
            stopped.set()
            await worker
            await chat.client.delete(path, headers=chat.auth)
            await close_job_queues()
