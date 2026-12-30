"""Tests for bounded BullMQ worker shutdown, embedding exponential backoff/cooldown, and chunk batching."""
import asyncio
import json
import uuid
from unittest.mock import AsyncMock, MagicMock

import httpx
import pytest

from app.core import embeddings
from app.core.jobs import _close_worker_bounded
from app.services import document_ingest


@pytest.fixture(autouse=True)
def _reset_rate_limit():
    embeddings.reset_embeddings_rate_limit()
    yield
    embeddings.reset_embeddings_rate_limit()


@pytest.mark.asyncio
async def test_cloudflare_embed_batch_429_exponential_backoff_and_retry_after(monkeypatch):
    sleeps: list[float] = []
    now = {"t": 100.0}

    async def fake_sleep(seconds: float) -> None:
        sleeps.append(seconds)
        now["t"] += seconds

    attempts = 0

    def handler(_request: httpx.Request) -> httpx.Response:
        nonlocal attempts
        attempts += 1
        if attempts == 1:
            return httpx.Response(429, headers={"Retry-After": "3"}, text="rate limited")
        if attempts == 2:
            return httpx.Response(429, text="rate limited")
        if attempts == 3:
            return httpx.Response(429, text="rate limited")
        return httpx.Response(200, json={"data": [{"index": 0, "embedding": [0.25, 0.75]}]})

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        monkeypatch.setattr(embeddings, "_get_http_client", lambda: client)
        monkeypatch.setattr(embeddings.settings, "CLOUDFLARE_ACCOUNT_ID", "acc-1")
        monkeypatch.setattr(embeddings.settings, "CLOUDFLARE_API_TOKEN", "tok-1")
        monkeypatch.setattr(embeddings.time, "monotonic", lambda: now["t"])
        monkeypatch.setattr(embeddings.asyncio, "sleep", fake_sleep)
        monkeypatch.setattr(embeddings, "retry_delay", lambda idx, base, cap: min(cap, base * (2 ** idx)))

        res = await embeddings._cloudflare_embed_batch(["hello world"])

    assert res == [[0.25, 0.75]]
    assert attempts == 4
    # 1st 429 honors Retry-After=3s (> base 1s); 2nd=2s, 3rd=4s (exponential)
    assert sleeps == [3.0, 2.0, 4.0]
    # Successful 200 clears shared cooldown state
    assert embeddings._consecutive_rate_limits == 0
    assert embeddings._rate_limit_until == 0.0


@pytest.mark.asyncio
async def test_shared_cooldown_and_interactive_fast_fail(monkeypatch):
    sleeps: list[float] = []
    now = {"t": 50.0}

    async def fake_sleep(seconds: float) -> None:
        sleeps.append(seconds)
        now["t"] += seconds

    calls = 0

    def handler(_request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        if calls == 1:
            return httpx.Response(429, headers={"Retry-After": "10"}, text="rate limited")
        return httpx.Response(200, json={"data": [{"index": 0, "embedding": [0.1, 0.2]}]})

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        monkeypatch.setattr(embeddings, "_get_http_client", lambda: client)
        monkeypatch.setattr(embeddings.settings, "CLOUDFLARE_ACCOUNT_ID", "acc-1")
        monkeypatch.setattr(embeddings.settings, "CLOUDFLARE_API_TOKEN", "tok-1")
        monkeypatch.setattr(embeddings.time, "monotonic", lambda: now["t"])
        monkeypatch.setattr(embeddings.asyncio, "sleep", fake_sleep)
        monkeypatch.setattr(embeddings, "retry_delay", lambda idx, base, cap: min(cap, base * (2 ** idx)))

        # Interactive get_embedding fast-fails instead of stalling 10s
        interactive = await embeddings.get_embedding("quick query")
        assert interactive is None
        assert calls == 1
        assert sleeps == []

        # A subsequent interactive call during the 10s cooldown skips HTTP entirely
        interactive_2 = await embeddings.get_embedding("second query")
        assert interactive_2 is None
        assert calls == 1

        # Background batch waits out remaining cooldown and succeeds
        bg = await embeddings._cloudflare_embed_batch(["bg chunk"])
        assert bg == [[0.1, 0.2]]
        assert calls == 2
        assert sleeps == [10.0]


class _FakeWorker:
    def __init__(self, processing: set[asyncio.Task]):
        self.processing = processing
        self.paused_calls: list[bool] = []
        self.closed_forces: list[bool] = []

    async def pause(self, do_not_wait_active: bool = False) -> None:
        self.paused_calls.append(do_not_wait_active)

    async def close(self, force: bool = False) -> None:
        self.closed_forces.append(force)
        if force:
            for t in list(self.processing):
                if not t.done():
                    t.cancel()
            await asyncio.gather(*self.processing, return_exceptions=True)


@pytest.mark.asyncio
async def test_close_worker_bounded_behavior():
    # 1. Idle worker closes with force=False
    idle = _FakeWorker(set())
    await _close_worker_bounded(idle, grace_seconds=0.2)
    assert idle.paused_calls == [True]
    assert idle.closed_forces == [False]

    # 2. Busy worker finishing within grace closes with force=False
    async def quick_job():
        await asyncio.sleep(0.02)

    t_quick = asyncio.create_task(quick_job())
    busy_quick = _FakeWorker({t_quick})
    await _close_worker_bounded(busy_quick, grace_seconds=0.5)
    assert busy_quick.closed_forces == [False]
    assert t_quick.done()

    # 3. Busy worker stuck beyond grace_seconds closes with force=True
    async def stuck_job():
        await asyncio.sleep(10)

    t_stuck = asyncio.create_task(stuck_job())
    busy_stuck = _FakeWorker({t_stuck})
    await _close_worker_bounded(busy_stuck, grace_seconds=0.05)
    assert busy_stuck.closed_forces == [True]
    assert t_stuck.cancelled()

    # 4. force_stopped triggers immediate force=True without waiting for grace_seconds
    t_forced = asyncio.create_task(stuck_job())
    busy_forced = _FakeWorker({t_forced})
    force_ev = asyncio.Event()
    force_ev.set()
    await _close_worker_bounded(busy_forced, force_stopped=force_ev, grace_seconds=5.0)
    assert busy_forced.closed_forces == [True]
    assert t_forced.cancelled()


@pytest.mark.asyncio
async def test_ingest_source_document_defers_embedding_with_pending_chunks(monkeypatch):
    embed_mock = AsyncMock(return_value=[[0.1, 0.2], [0.3, 0.4]])
    monkeypatch.setattr(document_ingest, "get_embeddings_batch", embed_mock)

    db = MagicMock()
    db.execute = AsyncMock()
    db.flush = AsyncMock()
    added: list = []
    db.add = MagicMock(side_effect=lambda obj: added.append(obj))
    db.add_all = MagicMock(side_effect=lambda objs: added.extend(objs))

    pending = []
    await document_ingest.ingest_source_document(
        db,
        uuid.uuid4(),
        space_id=uuid.uuid4(),
        source_id=uuid.uuid4(),
        source_kind="github_file",
        filename="a.py",
        file_type="py",
        external_path="a.py",
        chunks=[{"page_number": 1, "chunk_text": "def a(): pass", "metadata": {}}],
        pending_chunks=pending,
    )
    await document_ingest.ingest_source_document(
        db,
        uuid.uuid4(),
        space_id=uuid.uuid4(),
        source_id=uuid.uuid4(),
        source_kind="github_file",
        filename="b.py",
        file_type="py",
        external_path="b.py",
        chunks=[{"page_number": 1, "chunk_text": "def b(): pass", "metadata": {}}],
        pending_chunks=pending,
    )

    assert len(pending) == 2
    assert embed_mock.await_count == 0

    await document_ingest._embed_chunks_concurrently(pending)
    assert embed_mock.await_count == 1
    assert embed_mock.await_args.args[0] == ["def a(): pass", "def b(): pass"]
    assert pending[0].embedding == [0.1, 0.2]
    assert pending[1].embedding == [0.3, 0.4]
