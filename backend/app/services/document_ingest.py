import asyncio
import io
import os
import shutil
import uuid
from pathlib import Path
from typing import List, Optional, Tuple
import pandas as pd
from docx import Document as DocxReader
from pypdf import PdfReader
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.embeddings import get_embeddings_batch
from app.db.models import Document, DocumentChunk

SUPPORTED_DOC_EXTENSIONS = {
    "pdf", "docx", "csv", "tsv", "txt", "md", "json", "py", "ts", "js", "html", "css", "yml", "yaml"
}


def _chunk_text_blocks(text: str, max_chars: int = 2400) -> List[str]:
    paragraphs = [p.strip() for p in text.split("\n\n") if len(p.strip()) > 30]
    if not paragraphs and text.strip():
        paragraphs = [text.strip()]
    chunks: List[str] = []
    current = ""
    for para in paragraphs:
        if len(para) > max_chars:
            if current:
                chunks.append(current)
                current = ""
            for start in range(0, len(para), max_chars):
                part = para[start:start + max_chars].strip()
                if part:
                    chunks.append(part)
        elif not current:
            current = para
        elif len(current) + 2 + len(para) <= max_chars:
            current = f"{current}\n\n{para}"
        else:
            chunks.append(current)
            current = para
    if current:
        chunks.append(current)
    return chunks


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
    elif ext == "docx":
        doc = DocxReader(io.BytesIO(file_bytes))
        full_text = "\n\n".join(p.text.strip() for p in doc.paragraphs if p.text.strip())
        for block in _chunk_text_blocks(full_text):
            chunks_to_add.append(
                DocumentChunk(document_id=doc_id, page_number=1, chunk_text=block)
            )
    elif ext in {"csv", "tsv"}:
        sep = "\t" if ext == "tsv" else ","
        df = pd.read_csv(io.BytesIO(file_bytes), sep=sep)
        summary = (
            f"Dataset '{filename}' with {len(df)} rows and columns: {list(df.columns)}.\n"
            f"Sample rows:\n{df.head(25).to_string()}\n\nSummary stats:\n{df.describe(include='all').to_string()}"
        )
        for block in _chunk_text_blocks(summary, max_chars=1500):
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


async def _embed_chunks_concurrently(chunks: List[DocumentChunk], batch_size: int = 32) -> None:
    if not chunks:
        return
    texts = [c.chunk_text[:2400] for c in chunks]
    print(f"[Ingest] Embedding {len(chunks)} chunks in batches of {batch_size}...")
    vectors = await get_embeddings_batch(texts, batch_size=batch_size)
    embedded = 0
    for chunk, vec in zip(chunks, vectors):
        if vec:
            chunk.embedding = vec
            embedded += 1
    print(f"[Ingest] Embedded {embedded}/{len(chunks)} chunks.")


async def ingest_scoped_document(
    db: AsyncSession,
    user_id,
    filename: str,
    file_bytes: bytes,
    space_id=None,
    session_id=None,
) -> Document:
    """
    Saves, parses, and embeds an entire document scoped strictly to a Space or a Session.
    """
    clean_name = Path(filename or "document").name
    ext = clean_name.split(".")[-1].lower() if "." in clean_name else "txt"

    safe_disk_name = f"{user_id}_{uuid.uuid4().hex[:8]}_{clean_name}"
    file_path = os.path.join(str(settings.UPLOADS_DIR), safe_disk_name)
    await asyncio.to_thread(Path(file_path).write_bytes, file_bytes)

    doc_record = Document(
        user_id=user_id,
        space_id=space_id,
        session_id=session_id,
        filename=clean_name,
        file_type=ext,
        total_pages=1,
    )
    db.add(doc_record)
    await db.flush()

    total_pages, chunks_to_add = await asyncio.to_thread(
        parse_document_bytes_sync, file_bytes, ext, doc_record.id, clean_name
    )
    doc_record.total_pages = total_pages

    if chunks_to_add:
        await _embed_chunks_concurrently(chunks_to_add)
        db.add_all(chunks_to_add)

    return doc_record
