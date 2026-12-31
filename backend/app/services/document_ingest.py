import asyncio
import io
import logging
import re
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple
import pandas as pd
from docx import Document as DocxReader
from docx.oxml.table import CT_Tbl
from docx.oxml.text.paragraph import CT_P
from docx.table import Table
from docx.text.paragraph import Paragraph
from pypdf import PdfReader
from sqlalchemy import delete
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.embeddings import get_embeddings_batch
from app.db.models import Document, DocumentChunk

logger = logging.getLogger(__name__)
from app.services.attachment_storage import preview_content_type, save_attachment
from app.services.ocr import (
    IMAGE_DOC_EXTENSIONS,
    create_gemini_ocr,
    mime_type_for_image_ext,
    ocr_pdf_pages,
    read_ocr_config,
)

SUPPORTED_DOC_EXTENSIONS = {
    "pdf", "docx", "xlsx", "pptx", "csv", "tsv", "txt", "md", "json", "py", "ts", "tsx", "js", "jsx",
    "html", "css", "yml", "yaml", "sql", "sh", "go", "rs", "java", "c", "cpp", "h", "rb", "php",
    "png", "jpg", "jpeg", "webp", "gif",
}

_STRUCTURAL_BREAK_RE = re.compile(
    r"^(?:#{1,6}\s|(?:export\s+)?(?:async\s+)?(?:function|class|interface|type|const|let|def|fn|func|struct|enum)\s)"
)


def chunk_code_or_markdown(
    text: str,
    *,
    path: Optional[str] = None,
    max_chars: int = 2200,
    overlap_lines: int = 4,
) -> List[Dict[str, Any]]:
    """Splits code, Markdown, or notes into line-tracked chunks without dropping short lines."""
    normalized = (text or "").replace("\r\n", "\n").replace("\r", "\n")
    if not normalized.strip():
        return []
    max_chars = max(400, max_chars)
    overlap_lines = max(0, overlap_lines)
    lines = normalized.split("\n")
    chunks: List[Dict[str, Any]] = []

    start_idx = 0
    while start_idx < len(lines):
        end_idx = start_idx
        char_count = 0
        last_soft_break = -1

        while end_idx < len(lines):
            line = lines[end_idx]
            next_len = len(line) + 1
            if end_idx > start_idx and char_count + next_len > max_chars:
                break
            if end_idx > start_idx and (line.strip() == "" or _STRUCTURAL_BREAK_RE.match(line)):
                last_soft_break = end_idx
            char_count += next_len
            end_idx += 1

        if end_idx < len(lines) and last_soft_break > start_idx + 2 and char_count > max_chars * 0.65:
            end_idx = last_soft_break

        if end_idx == start_idx:
            long_line = lines[start_idx]
            for off in range(0, len(long_line), max_chars):
                part = long_line[off : off + max_chars].rstrip()
                if not part.strip():
                    continue
                line_num = start_idx + 1
                prefix = f"File: {path} (L{line_num}-L{line_num})\n" if path else ""
                chunks.append({"chunk_text": f"{prefix}{part}", "start_line": line_num, "end_line": line_num})
            start_idx += 1
            continue

        body = "\n".join(lines[start_idx:end_idx]).rstrip()
        if body.strip():
            start_line = start_idx + 1
            end_line = end_idx
            prefix = f"File: {path} (L{start_line}-L{end_line})\n" if path else ""
            chunks.append({"chunk_text": f"{prefix}{body}", "start_line": start_line, "end_line": end_line})

        if end_idx >= len(lines):
            break
        start_idx = max(start_idx + 1, end_idx - overlap_lines)

    return chunks


def _tail_overlap(text: str, overlap_chars: int) -> str:
    """Returns a clean trailing slice up to overlap_chars, snapping to a whitespace boundary."""
    if overlap_chars <= 0 or not text:
        return ""
    if len(text) <= overlap_chars:
        return text
    raw = text[-overlap_chars:]
    ws = raw.find(" ")
    nl = raw.find("\n")
    cut = min(x for x in (ws, nl) if x > 0) if (ws > 0 or nl > 0) else 0
    return raw[cut:].strip() if cut > 0 else raw.strip()


def _chunk_text_blocks(text: str, max_chars: int = 2200, overlap_chars: int = 200) -> List[str]:
    normalized = (text or "").replace("\r\n", "\n").replace("\r", "\n")
    paragraphs = [p.strip() for p in re.split(r"\n{2,}", normalized) if p.strip()]
    if not paragraphs:
        return []
    max_chars = max(400, max_chars)
    overlap_chars = max(0, min(overlap_chars, max_chars // 3))
    chunks: List[str] = []
    current = ""

    def _flush(buf: str) -> str:
        if buf:
            chunks.append(buf)
        return _tail_overlap(buf, overlap_chars)

    for para in paragraphs:
        if len(para) > max_chars:
            if current:
                _flush(current)
                current = ""
            step = max(200, max_chars - overlap_chars)
            for start in range(0, len(para), step):
                part = para[start:start + max_chars].strip()
                if part:
                    chunks.append(part)
                if start + max_chars >= len(para):
                    break
        elif not current:
            current = para
        elif len(current) + 2 + len(para) <= max_chars:
            current = f"{current}\n\n{para}"
        else:
            overlap = _flush(current)
            if overlap and len(overlap) + 2 + len(para) <= max_chars:
                current = f"{overlap}\n\n{para}"
            else:
                current = para
    if current:
        chunks.append(current)
    return chunks


def _extract_docx_blocks(doc: DocxReader) -> str:
    """Extracts paragraphs and tables from a DOCX file in document order."""
    blocks: List[str] = []
    body = getattr(doc.element, "body", None)
    if body is None:
        return "\n\n".join(p.text.strip() for p in doc.paragraphs if p.text.strip())

    for child in body:
        if isinstance(child, CT_P):
            txt = Paragraph(child, doc).text.strip()
            if txt:
                blocks.append(txt)
        elif isinstance(child, CT_Tbl):
            tbl = Table(child, doc)
            row_lines: List[str] = []
            for row in tbl.rows:
                cells = [" ".join(cell.text.split()) for cell in row.cells]
                if any(cells):
                    row_lines.append(" | ".join(cells))
            if row_lines:
                blocks.append("\n".join(row_lines))

    if not blocks:
        blocks = [p.text.strip() for p in doc.paragraphs if p.text.strip()]
    return "\n\n".join(blocks)


def _format_tabular_blocks(df: pd.DataFrame, filename: str, max_rows: int = 500, max_total_chars: int = 100_000) -> str:
    """Formats tabular summary plus individual rows beyond head(25) up to bounded limits."""
    parts = [
        f"Dataset '{filename}' with {len(df)} rows and columns: {list(df.columns)}.\n"
        f"Summary stats:\n{df.describe(include='all').to_string()}"
    ]
    total_chars = len(parts[0])
    row_lines: List[str] = []
    truncated_rows = False
    cols = list(df.columns)
    for idx, (_, row) in enumerate(df.iterrows()):
        if idx >= max_rows:
            truncated_rows = True
            break
        kv = " | ".join(f"{col}: {row[col]}" for col in cols)
        line = f"Row {idx + 1}: {kv}"
        if total_chars + len(line) + 1 > max_total_chars:
            truncated_rows = True
            break
        row_lines.append(line)
        total_chars += len(line) + 1
    if row_lines:
        parts.append("Rows:\n" + "\n".join(row_lines))
    if truncated_rows:
        parts.append(f"[Note: indexed first {len(row_lines)} of {len(df)} total rows.]")
    return "\n\n".join(parts)


def parse_document_bytes_sync(file_bytes: bytes, ext: str, doc_id, filename: str) -> Tuple[int, List[DocumentChunk]]:
    """Parses supported document formats into DocumentChunk rows without truncating pages/chunks."""
    chunks_to_add: List[DocumentChunk] = []
    total_pages = 1

    if ext == "pdf":
        reader = PdfReader(io.BytesIO(file_bytes))
        total_pages = max(1, len(reader.pages))
        for page_idx, page in enumerate(reader.pages):
            page_text = (page.extract_text() or "").strip()
            if not page_text:
                continue
            for block in _chunk_text_blocks(page_text):
                chunks_to_add.append(
                    DocumentChunk(
                        document_id=doc_id,
                        page_number=page_idx + 1,
                        chunk_text=block,
                    )
                )
    elif ext in {"xlsx", "pptx"}:
        from app.services.office_preview import office_data
        pages = office_data(file_bytes, ext)
        total_pages = len(pages)
        for number, page in enumerate(pages, 1):
            for block in _chunk_text_blocks(page):
                chunks_to_add.append(DocumentChunk(document_id=doc_id, page_number=number, chunk_text=block))
    elif ext == "docx":
        doc = DocxReader(io.BytesIO(file_bytes))
        full_text = _extract_docx_blocks(doc)
        for block in _chunk_text_blocks(full_text):
            chunks_to_add.append(
                DocumentChunk(document_id=doc_id, page_number=1, chunk_text=block)
            )
    elif ext in {"csv", "tsv"}:
        sep = "\t" if ext == "tsv" else ","
        df = pd.read_csv(io.BytesIO(file_bytes), sep=sep)
        summary = _format_tabular_blocks(df, filename)
        for block in _chunk_text_blocks(summary, max_chars=1800, overlap_chars=120):
            chunks_to_add.append(
                DocumentChunk(document_id=doc_id, page_number=1, chunk_text=block)
            )
    else:
        text = file_bytes.decode("utf-8", errors="ignore")
        for block in _chunk_text_blocks(text):
            chunks_to_add.append(
                DocumentChunk(document_id=doc_id, page_number=1, chunk_text=block)
            )

    return total_pages, chunks_to_add


async def parse_document_bytes(
    file_bytes: bytes | Path,
    ext: str,
    filename: str,
    *,
    ocr_fn=None,
    ocr_max_pages: int = 25,
    ocr_min_page_chars: int = 40,
    render_pdf_page=None,
    count_pdf_pages=None,
    on_progress=None,
    page_cache: list[str] | None = None,
) -> Dict[str, Any]:
    chunks: List[Dict[str, Any]] = []
    total_pages = 1
    ocr_used = False
    ocr_pages: List[int] = []
    ocr_warnings: List[str] = []

    if ext in IMAGE_DOC_EXTENSIONS:
        if ocr_fn is None:
            ocr_warnings.append("OCR is not enabled for image text extraction.")
            return {
                "total_pages": 1,
                "chunks": [],
                "ocr_used": False,
                "ocr_pages": [],
                "ocr_warnings": ocr_warnings,
            }
        if on_progress:
            on_progress("ocr", 0, 1)
        try:
            mime_type = preview_content_type(file_bytes) or mime_type_for_image_ext(ext)
            res = await ocr_fn(file_bytes, mime_type, filename=filename, page_number=1)
            extracted = str(res.get("text") or "").strip()
            if res.get("warnings"):
                ocr_warnings.extend(res["warnings"])
            if extracted:
                ocr_used = True
                ocr_pages = [1]
                for block in _chunk_text_blocks(extracted):
                    chunks.append({"page_number": 1, "chunk_text": block, "metadata": {"ocr_used": True}})
        except Exception as exc:
            ocr_warnings.append(f"Image OCR failed: {exc}")
        finally:
            if on_progress:
                on_progress("ocr", 1, 1)
        return {
            "total_pages": 1,
            "chunks": chunks,
            "ocr_used": ocr_used,
            "ocr_pages": ocr_pages,
            "ocr_warnings": ocr_warnings,
        }

    if ext == "pdf":
        loop = asyncio.get_running_loop()

        def _extract_pdf() -> List[str]:
            stream = file_bytes.open("rb") if isinstance(file_bytes, Path) else io.BytesIO(file_bytes)
            with stream, PdfReader(stream) as reader:
                total = len(reader.pages)
                stage = "checking_ocr" if ocr_fn else "extracting"
                if on_progress:
                    loop.call_soon_threadsafe(on_progress, stage, 0, total)
                pages = []
                for completed, page in enumerate(reader.pages, 1):
                    pages.append((page.extract_text() or "").strip())
                    if on_progress and (completed % 8 == 0 or completed == total):
                        loop.call_soon_threadsafe(on_progress, stage, completed, total)
                return pages

        # Space indexing commits native text before OCR. Reuse that extraction
        # when both phases run in this attempt, but rebuild it on a retry.
        extracted_pages = page_cache if page_cache is not None else []
        if not extracted_pages:
            extracted_pages.extend(await asyncio.to_thread(_extract_pdf))
        total_pages = max(1, len(extracted_pages))
        pages_for_chunking = list(extracted_pages)
        if ocr_fn is not None:
            ocr_kwargs: Dict[str, Any] = {
                "pdf_bytes": file_bytes,
                "extracted_pages": extracted_pages,
                "filename": filename,
                "ocr_fn": ocr_fn,
                "max_pages": ocr_max_pages,
                "min_page_chars": ocr_min_page_chars,
            }
            if render_pdf_page is not None:
                ocr_kwargs["render_page"] = render_pdf_page
            async def extracted_page_count(_pdf_bytes: bytes) -> int:
                return len(extracted_pages)
            ocr_kwargs["count_pages"] = count_pdf_pages or extracted_page_count
            if on_progress:
                ocr_kwargs["on_progress"] = lambda completed, total: on_progress("ocr", completed, total)
            ocr_res = await ocr_pdf_pages(**ocr_kwargs)
            pages_for_chunking = list(ocr_res["pages"])
            total_pages = max(total_pages, len(pages_for_chunking))
            ocr_used = bool(ocr_res["ocr_used"])
            ocr_pages = list(ocr_res["ocr_pages"])
            ocr_warnings = list(ocr_res["warnings"])

        ocr_page_set = set(ocr_pages)
        for idx, page_text in enumerate(pages_for_chunking):
            if page_cache is not None and ocr_fn and idx + 1 not in ocr_page_set:
                continue
            cleaned = (page_text or "").strip()
            if not cleaned:
                continue
            page_num = idx + 1
            for block in _chunk_text_blocks(cleaned):
                chunks.append({
                    "page_number": page_num,
                    "chunk_text": block,
                    "metadata": {"ocr_used": page_num in ocr_page_set} if page_num in ocr_page_set else {},
                })
        return {
            "total_pages": total_pages,
            "chunks": chunks,
            "ocr_used": ocr_used,
            "ocr_pages": ocr_pages,
            "ocr_warnings": ocr_warnings,
        }

    total_pages, sync_chunks = await asyncio.to_thread(parse_document_bytes_sync, file_bytes, ext, None, filename)
    chunks = [
        {"page_number": c.page_number, "chunk_text": c.chunk_text, "metadata": {}}
        for c in sync_chunks
    ]
    return {
        "total_pages": total_pages,
        "chunks": chunks,
        "ocr_used": False,
        "ocr_pages": [],
        "ocr_warnings": [],
    }


async def _embed_chunks_concurrently(
    chunks: List[DocumentChunk],
    batch_size: int = 16,
    on_progress=None,
) -> Tuple[int, int]:
    if not chunks:
        return 0, 0
    texts = [c.chunk_text[:2400] for c in chunks]
    logger.info("[Ingest] Embedding %d chunks in batches of %d...", len(chunks), batch_size)
    kwargs = {"on_progress": on_progress} if on_progress else {}
    vectors = await get_embeddings_batch(texts, batch_size=batch_size, **kwargs)
    embedded = 0
    for chunk, vec in zip(chunks, vectors):
        if vec:
            chunk.embedding = vec
            embedded += 1
    if embedded < len(chunks):
        logger.warning(
            "[Ingest] Embedded %d/%d chunks; remaining chunks will rely on lexical search.",
            embedded,
            len(chunks),
        )
    else:
        logger.info("[Ingest] Embedded %d/%d chunks.", embedded, len(chunks))
    return embedded, len(chunks)


async def ingest_scoped_document(
    db: AsyncSession,
    user_id,
    filename: str,
    file_bytes: bytes,
    space_id=None,
    session_id=None,
    source_id=None,
    source_kind: str = "file",
    ocr_fn: Any = "default",
    ocr_max_pages: Optional[int] = None,
    parsed: Optional[Dict[str, Any]] = None,
    on_progress=None,
) -> Document:
    """
    Saves, parses, and embeds an entire document scoped strictly to a Space or a Session.
    """
    clean_name = Path(filename or "document").name
    ext = clean_name.split(".")[-1].lower() if "." in clean_name else "txt"
    if parsed is None:
        ocr_cfg = read_ocr_config()
        resolved_ocr = create_gemini_ocr(config=ocr_cfg) if ocr_fn == "default" else ocr_fn
        max_pages = ocr_max_pages if ocr_max_pages is not None else ocr_cfg.max_pages

        parsed = await parse_document_bytes(
            file_bytes,
            ext,
            clean_name,
            ocr_fn=resolved_ocr,
            ocr_max_pages=max_pages,
            ocr_min_page_chars=ocr_cfg.min_page_chars,
            on_progress=on_progress,
        )
    doc_meta: Dict[str, Any] = {}
    if parsed["ocr_used"]:
        doc_meta["ocr_used"] = True
        doc_meta["ocr_pages"] = parsed["ocr_pages"]
    if parsed["ocr_warnings"]:
        doc_meta["ocr_warnings"] = parsed["ocr_warnings"]

    doc_record = Document(
        user_id=user_id,
        space_id=space_id,
        session_id=session_id,
        source_id=source_id,
        source_kind=source_kind,
        filename=clean_name,
        file_type=ext,
        total_pages=parsed["total_pages"],
        meta=doc_meta,
    )
    db.add(doc_record)
    await db.flush()

    chunks_to_add = [
        DocumentChunk(
            document_id=doc_record.id,
            page_number=int(c["page_number"]),
            chunk_text=str(c["chunk_text"]),
            meta=dict(c.get("metadata") or {}),
        )
        for c in parsed["chunks"]
    ]
    if chunks_to_add:
        await _embed_chunks_concurrently(
            chunks_to_add, on_progress=(lambda completed, total: on_progress("embedding", completed, total)) if on_progress else None,
        )
        db.add_all(chunks_to_add)

    if on_progress:
        on_progress("storing")
    stored = await save_attachment(
        clean_name,
        file_bytes,
        user_id=user_id,
        namespace="documents",
        file_id=doc_record.id,
    )
    doc_record.storage_key = stored["storage_key"]
    doc_record.content_hash = stored.get("sha256")
    doc_record._stored_size = stored.get("size", len(file_bytes))
    doc_record._stored_mime = stored.get("mime_type", "application/octet-stream")
    doc_record.ocr_used = parsed["ocr_used"]
    doc_record.ocr_pages = parsed["ocr_pages"]
    doc_record.ocr_warnings = parsed["ocr_warnings"]
    return doc_record


async def ingest_source_document(
    db: AsyncSession,
    user_id,
    *,
    space_id=None,
    session_id=None,
    source_id=None,
    source_kind: str = "file",
    filename: str,
    file_type: str,
    external_path: Optional[str] = None,
    canonical_url: Optional[str] = None,
    content_hash: Optional[str] = None,
    storage_key: Optional[str] = None,
    doc_metadata: Optional[Dict[str, Any]] = None,
    chunks: Optional[List[Dict[str, Any]]] = None,
    pending_chunks: Optional[List[DocumentChunk]] = None,
) -> Document:
    """Replaces any prior synced document for (source_id, external_path) and inserts chunks + embeddings."""
    if source_id is not None and external_path is not None:
        await db.execute(
            delete(Document).where(
                Document.source_id == source_id,
                Document.external_path == external_path,
            )
        )

    doc_record = Document(
        user_id=user_id,
        space_id=space_id,
        session_id=session_id,
        source_id=source_id,
        source_kind=source_kind,
        filename=filename[:255],
        file_type=file_type[:50],
        storage_key=storage_key,
        external_path=external_path,
        canonical_url=canonical_url,
        content_hash=content_hash,
        meta=dict(doc_metadata or {}),
        total_pages=1,
    )
    db.add(doc_record)
    await db.flush()

    chunk_rows = [
        DocumentChunk(
            document_id=doc_record.id,
            page_number=int(c.get("page_number", 1)),
            chunk_text=str(c.get("chunk_text", "")),
            meta=dict(c.get("metadata") or {}),
        )
        for c in (chunks or [])
        if str(c.get("chunk_text", "")).strip()
    ]
    if chunk_rows:
        if pending_chunks is not None:
            pending_chunks.extend(chunk_rows)
        else:
            await _embed_chunks_concurrently(chunk_rows)
            db.add_all(chunk_rows)
    return doc_record
