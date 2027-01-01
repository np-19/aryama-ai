"""Tests for Gemini OCR, scanned PDF fallback, OCR_MAX_PAGES cap, and image Space ingestion."""
import httpx
import pytest

from app.services.document_ingest import parse_document_bytes
from app.services.ocr import OcrConfig, create_gemini_ocr, ocr_pdf_pages


def _build_mixed_pdf() -> bytes:
    def stream(data: bytes, attributes: bytes = b"") -> bytes:
        return b"<< /Length %d %s >>\nstream\n" % (len(data), attributes) + data + b"\nendstream"

    image_attributes = b"/Type /XObject /Subtype /Image /Width 8 /Height 8 /ColorSpace /DeviceGray /BitsPerComponent 8"
    scan = (b"\xff" * 8 + b"\x00\xff" * 4) * 4
    page_contents = [
        b"",
        b"BT /F1 12 Tf 72 720 Td (Chapter 1) Tj ET",
        b"q 612 0 0 792 0 0 cm /White Do Q",
        b"q 612 0 0 792 0 0 cm /Scan Do Q",
        b"q 612 0 0 792 0 0 cm /Scan Do Q BT /F1 12 Tf 72 720 Td (5) Tj ET",
    ]
    objects = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Kids [6 0 R 8 0 R 10 0 R 12 0 R 14 0 R] /Count 5 >>",
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
        stream(scan, image_attributes),
        stream(b"\xff" * 64, image_attributes),
    ]
    for content in page_contents:
        objects.extend([
            b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents %d 0 R "
            b"/Resources << /Font << /F1 3 0 R >> /XObject << /Scan 4 0 R /White 5 0 R >> >> >>"
            % (len(objects) + 2),
            stream(content),
        ])
    pdf = bytearray(b"%PDF-1.4\n")
    offsets = [b"0000000000 65535 f \n"]
    for index, obj in enumerate(objects, 1):
        offsets.append(b"%010d 00000 n \n" % len(pdf))
        pdf.extend(b"%d 0 obj\n%s\nendobj\n" % (index, obj))
    startxref = len(pdf)
    pdf.extend(b"xref\n0 %d\n" % len(offsets) + b"".join(offsets))
    pdf.extend(b"trailer\n<< /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n" % (len(offsets), startxref))
    return bytes(pdf)


@pytest.mark.asyncio
async def test_create_gemini_ocr_retries_transient_and_strips_thoughts():
    calls = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        if calls < 3:
            return httpx.Response(503 if calls == 1 else 429, json={"error": {"message": "Busy"}})
        return httpx.Response(
            200,
            json={
                "candidates": [{
                    "content": {
                        "parts": [
                            {"thought": True, "text": "internal thought"},
                            {"text": "Extracted invoice total: $42.00"},
                        ]
                    }
                }]
            },
        )

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        ocr = create_gemini_ocr(
            api_key="AIzaSyTestKey12345678901234567890",
            config=OcrConfig(enabled=True, models=("gemini-3.5-flash-lite",), max_pages=25),
            client=client,
            retry_base_delay=0.01,
        )
        assert ocr is not None
        res = await ocr(b"fake-png-bytes", "image/png", filename="invoice.png")

    assert calls == 3
    assert res["text"] == "Extracted invoice total: $42.00"


@pytest.mark.asyncio
async def test_ocr_pdf_pages_enforces_max_pages_and_handles_failures():
    progress = []
    async def fake_count(_pdf: bytes) -> int:
        return 4

    async def fake_render(_pdf: bytes, page_num: int):
        return f"png-{page_num}".encode("utf-8")

    async def fake_ocr(data: bytes, mime: str, filename=None, page_number=None):
        if page_number == 2:
            raise RuntimeError("transient error")
        return {"text": f"OCR content page {page_number}"}

    res = await ocr_pdf_pages(
        pdf_bytes=b"%PDF-1.4",
        extracted_pages=["", "", "", ""],
        filename="scan.pdf",
        ocr_fn=fake_ocr,
        max_pages=2,
        min_page_chars=40,
        render_page=fake_render,
        count_pages=fake_count,
        on_progress=lambda completed, total: progress.append((completed, total)),
    )
    assert res["ocr_used"] is True
    assert res["ocr_pages"] == [1]
    assert res["pages"][0] == "OCR content page 1"
    assert len(res["warnings"]) == 2
    assert "OCR page limit reached (2 pages)" in res["warnings"][0]
    assert "OCR failed on page 2" in res["warnings"][1]
    assert progress == [(0, 2), (1, 2), (2, 2)]


@pytest.mark.asyncio
async def test_parse_document_bytes_image():
    async def fake_ocr(data: bytes, mime: str, filename=None, page_number=None):
        return {"text": "Diagram text extracted via OCR"}

    img_res = await parse_document_bytes(b"\x89PNG\r\n\x1a\nabc", "png", "diagram.png", ocr_fn=fake_ocr)
    assert img_res["ocr_used"] is True
    assert img_res["ocr_pages"] == [1]
    assert img_res["chunks"][0]["chunk_text"] == "Diagram text extracted via OCR"
    assert img_res["chunks"][0]["metadata"]["ocr_used"] is True


@pytest.mark.asyncio
async def test_pdf_ocr_skips_blank_pages_and_text_dividers():
    calls = []

    async def fake_ocr(data, mime, filename=None, page_number=None):
        assert data.startswith(b"\x89PNG\r\n\x1a\n")
        assert mime == "image/png"
        calls.append(page_number)
        return {"text": f"Scanned text from page {page_number}"}

    result = await parse_document_bytes(_build_mixed_pdf(), "pdf", "mixed.pdf", ocr_fn=fake_ocr, ocr_max_pages=2)

    assert result["total_pages"] == 5
    assert sorted(calls) == result["ocr_pages"] == [4, 5]
    assert result["ocr_warnings"] == []
    assert [chunk["page_number"] for chunk in result["chunks"]] == [2, 4, 5]
    assert result["chunks"][0]["chunk_text"] == "Chapter 1"
    assert result["chunks"][1]["metadata"]["ocr_used"] is True


@pytest.mark.asyncio
async def test_ingest_scoped_document_reuses_preparsed_output(monkeypatch):
    import uuid
    from unittest.mock import AsyncMock, MagicMock
    from app.services import document_ingest

    parse_mock = AsyncMock(side_effect=AssertionError("parse_document_bytes should not be called again"))
    monkeypatch.setattr(document_ingest, "parse_document_bytes", parse_mock)
    monkeypatch.setattr(document_ingest, "get_embeddings_batch", AsyncMock(return_value=[[0.1] * 3]))
    monkeypatch.setattr(
        document_ingest,
        "save_attachment",
        AsyncMock(return_value={"storage_key": "local:documents/00000000000000000000000000000001"}),
    )

    fake_db = MagicMock()
    fake_db.add = MagicMock()
    fake_db.add_all = MagicMock()
    fake_db.flush = AsyncMock()

    preparsed = {
        "total_pages": 2,
        "chunks": [{"page_number": 1, "chunk_text": "Scanned text", "metadata": {"ocr_used": True}}],
        "ocr_used": True,
        "ocr_pages": [1],
        "ocr_warnings": [],
    }
    doc = await document_ingest.ingest_scoped_document(
        fake_db,
        uuid.uuid4(),
        "scan.pdf",
        b"%PDF-1.4",
        parsed=preparsed,
    )
    assert doc.ocr_used is True
    assert doc.ocr_pages == [1]
    parse_mock.assert_not_awaited()


@pytest.mark.asyncio
async def test_store_chat_uploads_preserves_ocr_metadata(monkeypatch):
    import uuid
    from unittest.mock import AsyncMock, MagicMock
    from fastapi import UploadFile
    from io import BytesIO
    from app.services import chat_preparation

    uid = uuid.uuid4()
    sid = uuid.uuid4()
    fake_doc = MagicMock(
        id=uuid.uuid4(),
        filename="scan.pdf",
        storage_key=f"local:users/{uid.hex}/documents/00000000000000000000000000000001",
        content_hash="a" * 64,
        ocr_used=True,
        ocr_pages=[1],
        ocr_warnings=["Page 2 skipped"],
    )
    monkeypatch.setattr(chat_preparation, "assert_storage_quota", AsyncMock())
    monkeypatch.setattr(chat_preparation, "add_stored_file", MagicMock())
    monkeypatch.setattr(chat_preparation, "ingest_scoped_document", AsyncMock(return_value=fake_doc))

    parsed_pdf = {
        "total_pages": 1,
        "chunks": [{"page_number": 1, "chunk_text": "Scanned", "metadata": {"ocr_used": True}}],
        "ocr_used": True,
        "ocr_pages": [1],
        "ocr_warnings": ["Page 2 skipped"],
    }
    stored, _ = await chat_preparation._store_chat_uploads(
        stored=[],
        db=MagicMock(),
        user_id=uid,
        session_id=sid,
        images=[],
        documents=[chat_preparation.PendingChatDocument(
            "scan.pdf", UploadFile(BytesIO(b"%PDF-1.4")), len(b"%PDF-1.4"), parsed_pdf,
        )],
    )
    assert len(stored) == 1
    assert stored[0]["filename"] == "scan.pdf"
    assert stored[0]["ocr_used"] is True
    assert stored[0]["ocr_pages"] == [1]
    assert stored[0]["ocr_warnings"] == ["Page 2 skipped"]


async def test_file_backed_pdf_reuses_native_pages_and_only_returns_ocr_changes(tmp_path, monkeypatch):
    from app.services import document_ingest

    path = tmp_path / "doc"
    path.write_bytes(_build_mixed_pdf())
    cache = []
    native = await parse_document_bytes(path, "pdf", "mixed.pdf", page_cache=cache)
    assert native["total_pages"] == len(cache) == 5
    assert cache[1] == "Chapter 1"

    def unexpected_reader(*args):
        pytest.fail("PDF parsed twice")

    async def recognize(data, mime, **kwargs):
        assert mime == "image/png"
        return {"text": "Recovered text"}

    monkeypatch.setattr(document_ingest, "PdfReader", unexpected_reader)
    result = await parse_document_bytes(path, "pdf", "mixed.pdf", ocr_fn=recognize, page_cache=cache)
    assert [c["page_number"] for c in result["chunks"]] == [4, 5]
    assert list(tmp_path.iterdir()) == [path]
