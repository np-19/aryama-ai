"""Tests for Space KB ingestion, embedding resilience, search_knowledge_base, read_space_source, and smart pre-retrieval."""
import asyncio
import io
import json
import uuid
from datetime import datetime, timezone
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

import httpx
import pytest
from docx import Document as DocxWriter
from sqlalchemy import create_engine
from sqlalchemy.orm import Session
from sqlalchemy.schema import CreateTable

from app.core import embeddings
from app.db.models import Document, DocumentChunk, Space, SpaceSource, User
from app.orchestrator.agent import AgentOrchestrator
from app.orchestrator.prompts import build_system_instruction
from app.providers.base import BaseLLMProvider
from app.providers.models import LLMChunk, LLMChunkType
from app.services import document_ingest, file_index
from app.services.ocr import ocr_pdf_pages
from app.tools import file_search
from evals.test_stop_generation import EMPTY_MEMORY, EMPTY_SCOPE


class _AsyncSqliteSession:
    def __init__(self, sync_session: Session):
        self._db = sync_session

    def add(self, obj):
        self._db.add(obj)

    def add_all(self, objs):
        self._db.add_all(objs)

    async def execute(self, stmt, params=None):
        return self._db.execute(stmt, params or {})

    async def scalar(self, stmt):
        return self._db.scalar(stmt)

    async def scalars(self, stmt):
        return self._db.scalars(stmt)

    async def flush(self):
        self._db.flush()

    async def commit(self):
        self._db.commit()

    async def rollback(self):
        self._db.rollback()

    def begin_nested(self):
        return _AsyncNestedTx(self._db.begin_nested())


class _AsyncNestedTx:
    def __init__(self, tx):
        self._tx = tx

    async def __aenter__(self):
        return self._tx.__enter__()

    async def __aexit__(self, exc_type, exc, tb):
        return self._tx.__exit__(exc_type, exc, tb)


@pytest.fixture
def kb_sqlite_db():
    engine = create_engine("sqlite://")
    with engine.begin() as conn:
        for model in (User, Space, SpaceSource, Document):
            conn.execute(CreateTable(model.__table__))
        conn.exec_driver_sql(
            """
            CREATE TABLE document_chunks (
                id UUID PRIMARY KEY,
                document_id UUID NOT NULL,
                page_number INTEGER NOT NULL DEFAULT 1,
                chunk_text TEXT NOT NULL,
                metadata JSON NOT NULL DEFAULT '{}',
                embedding TEXT,
                search_vector TEXT,
                created_at DATETIME NOT NULL
            )
            """
        )

    user_id = uuid.uuid4()
    space_id = uuid.uuid4()
    with Session(engine) as db:
        db.add(User(id=user_id, email="kb@example.com", name="KB User", password_hash="x"))
        db.add(Space(id=space_id, user_id=user_id, name="Systems Space"))
        db.flush()
        yield _AsyncSqliteSession(db), user_id, space_id
    engine.dispose()


def test_chunk_text_blocks_preserves_short_headings_and_adds_overlap():
    text = "# Title\n\n- Key: 42\n\n" + ("Alpha paragraph. " * 28) + "\n\n" + ("Beta paragraph. " * 28)
    chunks = document_ingest._chunk_text_blocks(text, max_chars=500, overlap_chars=80)
    assert len(chunks) >= 2
    assert "# Title" in chunks[0]
    assert "- Key: 42" in chunks[0]
    # Trailing overlap from chunk 0 should appear at the start of chunk 1.
    tail_word = chunks[0].split()[-1]
    assert tail_word in chunks[1]


def test_docx_tables_and_csv_rows_beyond_25_are_indexed():
    doc = DocxWriter()
    doc.add_paragraph("System Overview")
    table = doc.add_table(rows=2, cols=2)
    table.cell(0, 0).text = "Service"
    table.cell(0, 1).text = "Port"
    table.cell(1, 0).text = "Redis"
    table.cell(1, 1).text = "6379"
    buf = io.BytesIO()
    doc.save(buf)

    _, docx_chunks = document_ingest.parse_document_bytes_sync(buf.getvalue(), "docx", uuid.uuid4(), "arch.docx")
    joined_docx = "\n".join(c.chunk_text for c in docx_chunks)
    assert "System Overview" in joined_docx
    assert "Redis | 6379" in joined_docx

    csv_lines = ["id,item,code"] + [f"{i},item_{i},SECRET_CODE_{i}" for i in range(1, 45)]
    _, csv_chunks = document_ingest.parse_document_bytes_sync(
        "\n".join(csv_lines).encode("utf-8"), "csv", uuid.uuid4(), "items.csv"
    )
    joined_csv = "\n".join(c.chunk_text for c in csv_chunks)
    assert "SECRET_CODE_40" in joined_csv


@pytest.mark.asyncio
async def test_cloudflare_embed_batch_retries_and_splits_on_400(monkeypatch):
    calls = []

    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content.decode("utf-8"))
        texts = body["input"]
        calls.append(len(texts))
        if len(calls) == 1:
            return httpx.Response(503, text="busy")
        if len(texts) > 1:
            return httpx.Response(400, text="batch too large")
        return httpx.Response(200, json={"data": [{"index": 0, "embedding": [0.5, 0.5]}]})

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        monkeypatch.setattr(embeddings, "_get_http_client", lambda: client)
        monkeypatch.setattr(embeddings.settings, "CLOUDFLARE_ACCOUNT_ID", "acc-1")
        monkeypatch.setattr(embeddings.settings, "CLOUDFLARE_API_TOKEN", "tok-1")
        monkeypatch.setattr(embeddings, "asyncio", asyncio)
        res = await embeddings._cloudflare_embed_batch(["first chunk", "second chunk"])

    assert res == [[0.5, 0.5], [0.5, 0.5]]
    assert calls == [2, 2, 1, 1]


@pytest.mark.asyncio
async def test_index_space_file_persists_text_for_embedding_queue(monkeypatch):
    source_id = uuid.uuid4()
    user_id = uuid.uuid4()
    doc_id = uuid.uuid4()
    source_obj = SimpleNamespace(
        id=source_id,
        user_id=user_id,
        space_id=uuid.uuid4(),
        kind="file",
        status="syncing",
        config={"file_type": "txt"},
        error_message=None,
        item_count=0,
        last_synced_at=None,
    )
    doc_obj = SimpleNamespace(
        id=doc_id, filename="notes.txt", file_type="txt", storage_key="local:documents/x", meta={},
    )

    saved = []
    class _SessionCtx:
        async def __aenter__(self):
            db = MagicMock()
            db.add_all.side_effect = saved.extend
            db.execute = AsyncMock(side_effect=[
                MagicMock(scalar_one_or_none=MagicMock(return_value=source_obj)),
                MagicMock(scalar_one_or_none=MagicMock(return_value=doc_obj)),
                MagicMock(),
            ])
            db.commit = AsyncMock()
            return db

        async def __aexit__(self, *args):
            return False

    monkeypatch.setattr(file_index, "AsyncSessionLocal", lambda: _SessionCtx())
    file_index.AsyncSessionLocal.begin = lambda: _SessionCtx()
    monkeypatch.setattr(file_index, "read_attachment", AsyncMock(return_value=b"hello world"))
    monkeypatch.setattr(
        file_index,
        "parse_document_bytes",
        AsyncMock(return_value={"chunks": [{"page_number": 1, "chunk_text": "hello world"}], "total_pages": 1, "ocr_warnings": []}),
    )
    monkeypatch.setattr(file_index, "_embed_chunks_concurrently", AsyncMock(return_value=(0, 1)))
    await file_index.index_space_file(source_id, user_id, last_attempt=False, ocr=None, ocr_max_pages=25, report=lambda *a: None)
    assert source_obj.status == "ready"
    assert source_obj.config["embedded_chunks"] == 0
    assert "pending" in source_obj.config["embedding_warning"]
    assert len(saved) == 1 and saved[0].chunk_text == "hello world" and saved[0].embedding is None


@pytest.mark.asyncio
async def test_ocr_pdf_pages_catches_large_image_page_with_header(monkeypatch):
    async def fake_count(_pdf):
        return 1

    async def fake_render(_pdf, _page):
        return b"\x89PNG\r\n\x1a\nfake"

    async def fake_ocr(data, mime, filename=None, page_number=None):
        return {"text": "Scanned body content from diagram."}

    monkeypatch.setattr("app.services.ocr._pages_with_large_images", AsyncMock(return_value={1}))
    monkeypatch.setattr("app.services.ocr._find_pdf_ocr_candidates", AsyncMock(return_value=[1]))

    res = await ocr_pdf_pages(
        pdf_bytes=b"%PDF-1.4",
        extracted_pages=["Chapter 1 Header — Confidential Internal Document Footer Text"],
        filename="diagram.pdf",
        ocr_fn=fake_ocr,
        max_pages=5,
        min_page_chars=40,
        render_page=fake_render,
        count_pages=fake_count,
    )
    assert res["ocr_used"] is True
    assert res["ocr_pages"] == [1]
    assert "Chapter 1 Header" in res["pages"][0]
    assert "Scanned body content" in res["pages"][0]


@pytest.mark.asyncio
async def test_search_knowledge_base_savepoint_isolation_and_no_700_truncation(kb_sqlite_db, monkeypatch):
    db, user_id, space_id = kb_sqlite_db
    src_id = uuid.uuid4()
    doc_id = uuid.uuid4()
    long_text = ("Introductory section. " * 40) + "TAIL_MARKER_AT_CHAR_1200"
    db.add(SpaceSource(id=src_id, user_id=user_id, space_id=space_id, kind="file", title="Renamed Architecture Guide", status="ready", item_count=1))
    db.add(Document(id=doc_id, user_id=user_id, space_id=space_id, source_id=src_id, source_kind="file", filename="arch_raw.pdf", file_type="pdf", total_pages=3))
    db.add(DocumentChunk(id=uuid.uuid4(), document_id=doc_id, page_number=2, chunk_text=long_text, created_at=datetime.now(timezone.utc)))
    await db.commit()

    async def slow_emb(_q):
        await asyncio.sleep(0.01)
        return [0.1, 0.2]

    monkeypatch.setattr(file_search, "get_embedding", slow_emb)
    # SQLite lacks cosine_distance / websearch_to_tsquery, so vector & FTS raise inside savepoints;
    # ILIKE fallback must still succeed without InFailedSQLTransactionError and match SpaceSource.title!
    hits = await file_search.search_knowledge_base(
        query="Summarize TAIL_MARKER_AT_CHAR_1200 from uploaded files",
        top_k=5,
        document_name="Renamed Architecture Guide",
        db=db,
        user_id=str(user_id),
        space_id=str(space_id),
    )
    assert isinstance(hits, list) and len(hits) == 1
    assert hits[0]["document"] == "arch_raw.pdf"
    assert hits[0]["source_title"] == "Renamed Architecture Guide"
    assert "TAIL_MARKER_AT_CHAR_1200" in hits[0]["content"]


@pytest.mark.asyncio
async def test_read_space_source_paginates_and_reports_pending(kb_sqlite_db):
    db, user_id, space_id = kb_sqlite_db
    s1 = uuid.uuid4()
    s2 = uuid.uuid4()
    d1 = uuid.uuid4()
    d2 = uuid.uuid4()
    db.add(SpaceSource(id=s1, user_id=user_id, space_id=space_id, kind="file", title="Guide.pdf", status="ready", item_count=1))
    db.add(SpaceSource(id=s2, user_id=user_id, space_id=space_id, kind="file", title="Pending.pdf", status="syncing", item_count=0))
    db.add(Document(id=d1, user_id=user_id, space_id=space_id, source_id=s1, source_kind="file", filename="Guide.pdf", file_type="pdf", total_pages=3))
    db.add(Document(id=d2, user_id=user_id, space_id=space_id, source_id=s2, source_kind="file", filename="Pending.pdf", file_type="pdf", total_pages=1))
    for p in (1, 2, 3):
        db.add(DocumentChunk(id=uuid.uuid4(), document_id=d1, page_number=p, chunk_text=f"Page {p} body.", created_at=datetime.now(timezone.utc)))
    await db.commit()

    listed = await file_search.read_space_source(db=db, user_id=str(user_id), space_id=str(space_id))
    assert listed["multiple_sources"] is True
    assert len(listed["available_sources"]) == 2

    page_res = await file_search.read_space_source(
        document_name="Guide.pdf", page_start=2, page_end=3, max_chunks=1,
        db=db, user_id=str(user_id), space_id=str(space_id),
    )
    assert page_res["returned_chunks"] == 1
    assert page_res["has_more"] is True
    assert page_res["next_chunk_offset"] == 1
    assert page_res["passages"][0]["page"] == 2

    pending_res = await file_search.read_space_source(
        document_name="Pending.pdf", db=db, user_id=str(user_id), space_id=str(space_id),
    )
    assert pending_res["status"] == "syncing"
    assert "indexing" in pending_res["message"].lower() or "syncing" in pending_res["message"].lower()


@pytest.mark.asyncio
async def test_plan_kb_preretrieval_modes_and_rewriter_fallback(monkeypatch):
    from app.services.knowledge_retrieval import KnowledgeRetrieval
    retrieval = KnowledgeRetrieval(session_id="s1", user_id="u1", space_id="sp1")

    # 1. Small corpus -> full_context
    small_scope = {**EMPTY_SCOPE, "total_ready_chars": 3500, "total_ready_chunks": 3, "space_sources": [{"title": "Doc.pdf", "kind": "file", "status": "ready", "filenames": ["Doc.pdf"]}]}
    p1 = await retrieval.plan("how does auth work?", [], small_scope)
    assert p1["mode"] == "full_context"

    # 2. Large corpus + page range -> read_pages
    large_scope = {
        **EMPTY_SCOPE,
        "total_ready_chars": 50_000,
        "total_ready_chunks": 30,
        "space_sources": [{"title": "Spec.pdf", "kind": "file", "status": "ready", "filenames": ["Spec.pdf"], "preview": "API auth spec"}],
    }
    p2 = await retrieval.plan("explain pages 4-6 of Spec.pdf", [], large_scope)
    assert p2["mode"] == "read_pages" and p2["document_name"] == "Spec.pdf" and (p2["page_start"], p2["page_end"]) == (4, 6)

    # 3. Large corpus + summary prompt -> overview
    p3 = await retrieval.plan("Summarize the files and context available in this Space.", [], large_scope)
    assert p3["mode"] == "overview"

    # 4. Large corpus + conversational prompt -> rewriter timeout falls back to cleaned domain query (not raw prompt)
    monkeypatch.setattr("app.orchestrator.agent.settings.GEMINI_API_KEY", "fake-key")
    monkeypatch.setattr("app.services.knowledge_retrieval.generate_with_gemini_fallback", AsyncMock(side_effect=TimeoutError()))
    p4 = await retrieval.plan("Based on the uploaded files, please explain token rotation.", [], large_scope)
    assert p4["mode"] == "search"
    assert "uploaded" not in p4["queries"][0].lower()
    assert "token" in p4["queries"][0].lower() and "rotation" in p4["queries"][0].lower()


@pytest.mark.asyncio
async def test_space_context_placement_manifest_and_always_search_false():
    captured = {}

    class CaptureProvider(BaseLLMProvider):
        def __init__(self):
            super().__init__(model_id="gemini-3.5-flash-lite", model_name="gemini-3.5-flash-lite")

        async def stream_chat(self, messages, system_instruction, tools=None, temperature=0.2):
            captured["system"] = system_instruction
            captured["messages"] = messages
            captured["tools"] = {t.name for t in (tools or [])}
            yield LLMChunk(type=LLMChunkType.TOKEN, text="Done.")
            yield LLMChunk(type=LLMChunkType.DONE)

    scope_false = {
        **EMPTY_SCOPE,
        "space_name": "Backend",
        "always_search_kb": False,
        "strict_kb_only": False,
        "total_ready_chars": 40_000,
        "total_ready_chunks": 20,
        "space_sources": [
            {"id": "1", "kind": "file", "title": "RetryGuide.pdf", "status": "ready", "chunks_count": 20, "total_pages": 8, "preview": "Exponential backoff and jitter", "config": {}},
        ],
    }

    with patch("app.orchestrator.agent.LLMProviderRegistry.get_provider", return_value=CaptureProvider()), \
         patch("app.services.memory_context.MemoryContext.load", AsyncMock(return_value=dict(EMPTY_MEMORY))), \
         patch("app.orchestrator.turn_context.TurnContext.load_scope", AsyncMock(return_value=scope_false)), \
         patch("app.orchestrator.turn_context.TurnContext.load_summary", AsyncMock(return_value=("", None))), \
         patch("app.orchestrator.agent.ChatTurnPersistence.save_reply", AsyncMock(return_value="m1")):
        orch = AgentOrchestrator(db=None, session_id="00000000-0000-0000-0000-000000000001", user_id="00000000-0000-0000-0000-000000000002", space_id="00000000-0000-0000-0000-000000000003")
        events = [raw async for raw in orch.run_stream("How does retry backoff work?")]

    assert not any(e["type"] == "tool_start" for e in events)
    assert "search_knowledge_base" in captured["tools"]
    assert "read_space_source" in captured["tools"]
    assert "RetryGuide.pdf" in captured["system"]
    assert "Exponential backoff and jitter" in captured["system"]
    assert "PROACTIVE KNOWLEDGE BASE RULE" in captured["system"]
    # SpaceContext sits before GENERATIVE UI & VISUALS for higher prompt salience.
    assert captured["system"].index("<SpaceContext") < captured["system"].index("GENERATIVE UI & VISUALS")


async def test_space_embeddings_bounded_batches_and_progress(monkeypatch):
    from pgvector import HalfVector
    sizes, progress = [], []

    async def embed(rows, on_progress):
        sizes.append(len(rows))
        for row in rows:
            row.embedding = [0.25] * 1024
        on_progress(len(rows), len(rows))
        return len(rows), len(rows)

    monkeypatch.setattr(file_index, "_embed_chunks_concurrently", embed)
    chunks = [{"page_number": i, "chunk_text": "text"} for i in range(1, 301)]
    rows, count = await file_index._embedded_chunks(uuid.uuid4(), chunks, lambda *args: progress.append(args))
    assert count == 300 and sizes == [128, 128, 44]
    assert [p[1:] for p in progress] == [(0, 300), (128, 300), (256, 300), (300, 300)]
    assert all(isinstance(row.embedding, HalfVector) for row in rows)
