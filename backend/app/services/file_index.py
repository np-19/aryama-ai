"""Persist Space uploads and index their text in the background."""
import asyncio
import hashlib
import logging
import mimetypes
import uuid
from contextlib import AsyncExitStack
from datetime import datetime, timezone
from pathlib import Path

from pgvector import HalfVector
from sqlalchemy import delete, select, type_coerce, update
from sqlalchemy.dialects.postgresql import JSONB

from app.core.config import settings
from app.core.jobs import FILE_JOBS, enqueue_file_index, file_index_failed, run_job_worker
from app.core.retry import is_transient_gemini_status
from app.db.database import AsyncSessionLocal
from app.db.models import Document, DocumentChunk, SpaceSource, StoredFile
from app.services.attachment_cleanup import queue_attachment_cleanup
from app.services.attachment_storage import AttachmentStorageError, document_path, read_attachment, store_document
from app.services.document_ingest import _embed_chunks_concurrently, parse_document_bytes
from app.services.file_validation import sha256_path, validate_file_magic
from app.services.ocr import IMAGE_DOC_EXTENSIONS, create_gemini_ocr, read_ocr_config
from app.services.storage_quota import add_stored_file

logger = logging.getLogger(__name__)
CHUNK_BATCH_SIZE = 128


def _describe_indexing_error(exc: Exception) -> str:
    if isinstance(exc, AttachmentStorageError):
        return "File storage is unavailable. Retry indexing when storage is reachable."
    if isinstance(exc, TimeoutError):
        return "File indexing timed out. Retry indexing or try a smaller file."
    if isinstance(exc, MemoryError):
        return "File is too large to index right now. Try a smaller file."
    text = str(exc).strip().lower()
    if "password" in text or "encrypt" in text:
        return "Could not read the file because it appears to be password-protected."
    if "empty" in text or "no readable text" in text:
        return "No readable text was found in this file."
    if isinstance(exc, ValueError) and any(
        hint in text for hint in ("unsupported", "invalid", "corrupt", "magic", "signature", "mismatch")
    ):
        return "Could not read the file. It may be corrupted or in an unsupported format."
    if "ocr" in text:
        return "OCR could not finish. Extracted text is still searchable."
    if "embedding" in text:
        return "Embedding service was unavailable while indexing. Retry indexing later."
    return f"File indexing failed ({type(exc).__name__}). Retry indexing to try again."


async def stage_space_file(db, user_id, space_id, filename, file_type, data, storage_keys):
    doc_id = uuid.uuid4()
    storage_key, digest, size_bytes = await store_document(filename, data, user_id=user_id, file_id=doc_id)
    storage_keys.append(storage_key)
    return await register_space_file(
        db, user_id, space_id, filename, file_type, storage_key, digest,
        document_id=doc_id, size_bytes=size_bytes,
    )


async def register_space_file(
    db, user_id, space_id, filename, file_type, storage_key, digest=None, *,
    document_id=None, size_bytes: int = 0,
):
    doc_id = document_id or uuid.uuid4()
    source = SpaceSource(
        id=uuid.uuid4(), user_id=user_id, space_id=space_id, kind="file",
        title=filename[:255], config={"file_type": file_type}, status="queued",
    )
    doc = Document(
        id=doc_id, user_id=user_id, space_id=space_id, source_id=source.id,
        source_kind="file", filename=filename[:255], file_type=file_type,
        storage_key=storage_key, total_pages=1,
        content_hash=digest,
    )
    db.add(source)
    await db.flush()
    db.add(doc)
    await db.flush()
    mime_type = mimetypes.guess_type(filename)[0] or "application/octet-stream"
    add_stored_file(
        db,
        file_id=doc_id,
        user_id=user_id,
        storage_key=storage_key,
        filename=filename[:255],
        mime_type=mime_type,
        size_bytes=size_bytes,
        sha256=digest,
        origin="space_file",
        space_id=space_id,
        document_id=doc_id,
    )
    return {
        "id": str(doc.id), "source_id": str(source.id), "filename": filename,
        "file_type": file_type, "total_pages": 1, "chunks_count": 0,
        "space_id": str(space_id), "status": "QUEUED",
    }


async def _embedded_chunks(doc_id, chunks, report):
    rows = [
        DocumentChunk(document_id=doc_id, page_number=c["page_number"],
                      chunk_text=c["chunk_text"], meta=c.get("metadata") or {})
        for c in chunks
    ]
    embedded_count = 0
    if rows:
        report("embedding", 0, len(rows))
    for start in range(0, len(rows), CHUNK_BATCH_SIZE):
        batch = rows[start:start + CHUNK_BATCH_SIZE]
        count, _ = await _embed_chunks_concurrently(
            batch, on_progress=lambda completed, total: report("embedding", start + completed, len(rows)),
        )
        embedded_count += count
        # Store the same half precision as the destination column, without keeping
        # a Python list of 1024 float objects for every chunk until the commit.
        for row in batch:
            if row.embedding is not None:
                row.embedding = HalfVector(row.embedding)
    return rows, embedded_count


async def _save_chunks(db, rows):
    # Limit SQL parameter and generated search-vector buffers per flush while
    # preserving a single atomic commit for the document.
    while rows:
        batch = rows[:CHUNK_BATCH_SIZE]
        del rows[:CHUNK_BATCH_SIZE]
        db.add_all(batch)
        if rows:
            await db.flush()
            for row in batch:
                db.expunge(row)


async def index_space_file(source_id, user_id, last_attempt, ocr, ocr_max_pages, report):
    scope = (SpaceSource.id == source_id, SpaceSource.user_id == user_id, SpaceSource.kind == "file")
    async with AsyncSessionLocal() as db:
        source = (await db.execute(update(SpaceSource).where(
            *scope, SpaceSource.status.in_(("queued", "syncing")),
        ).values(
            status="syncing", error_message=None,
            config=SpaceSource.config.op("-")("index_progress"),
        ).returning(SpaceSource))).scalar_one_or_none()
        if source is None:
            return
        doc = (await db.execute(select(Document).where(
            Document.source_id == source_id, Document.user_id == user_id, Document.space_id == source.space_id,
        ))).scalar_one_or_none()
        config = dict(source.config)
        doc_info = (doc.id, doc.filename, doc.file_type, doc.storage_key, getattr(doc, "content_hash", None)) if doc else None
        await db.commit()

    files = AsyncExitStack()
    try:
        if doc_info is None:
            raise RuntimeError("Missing stored file.")
        doc_id, filename, file_type, storage_key, content_hash = doc_info
        report("reading")
        if file_type == "pdf":
            data = await files.enter_async_context(document_path(storage_key))
            head = await asyncio.to_thread(lambda: data.open("rb").read(8192))
        else:
            data = await read_attachment({"storage_key": storage_key})
            head = data[:8192]
        try:
            validate_file_magic(head, file_type, filename)
        except ValueError as exc:
            async with AsyncSessionLocal.begin() as db:
                await db.execute(update(SpaceSource).where(*scope).values(
                    status="error", error_message=str(exc),
                ))
                await db.execute(delete(Document).where(Document.id == doc_id))
                await queue_attachment_cleanup(db, [storage_key])
            return
        if not content_hash:
            computed_hash = await (
                asyncio.to_thread(sha256_path, data)
                if isinstance(data, Path)
                else asyncio.to_thread(lambda: hashlib.sha256(data).hexdigest())
            )
            async with AsyncSessionLocal.begin() as db:
                await db.execute(update(Document).where(Document.id == doc_id).values(content_hash=computed_hash))
                await db.execute(update(StoredFile).where(StoredFile.document_id == doc_id).values(sha256=computed_hash))
        needs_ocr = ocr is not None and (file_type == "pdf" or file_type in IMAGE_DOC_EXTENSIONS)
        page_cache = [] if needs_ocr and file_type == "pdf" else None
        if not config.get("native_indexed"):
            report("extracting")
            native = await parse_document_bytes(
                data, file_type, filename, on_progress=report,
                **({"page_cache": page_cache} if page_cache is not None else {}),
            )
            rows, embedded_count = await _embedded_chunks(doc_id, native["chunks"], report)
            report("saving")
            async with AsyncSessionLocal.begin() as db:
                source = (await db.execute(select(SpaceSource).where(
                    *scope, SpaceSource.status == "syncing",
                ).with_for_update())).scalar_one_or_none()
                if source is None or source.config.get("native_indexed"):
                    return
                next_cfg = {
                    **source.config,
                    "native_indexed": True,
                    "embedded_chunks": embedded_count,
                    "total_chunks": len(rows),
                }
                if embedded_count < len(rows):
                    next_cfg["embedding_warning"] = "Semantic indexing pending. Keyword search is available."
                next_cfg.pop("index_progress", None)
                source.config = next_cfg
                source.item_count = 1
                if not needs_ocr:
                    source.status = "ready"
                    source.last_synced_at = datetime.now(timezone.utc)
                    if native["ocr_warnings"]:
                        source.config = {**source.config, "ocr_warnings": native["ocr_warnings"]}
                await db.execute(update(Document).where(Document.id == doc_id).values(total_pages=native["total_pages"]))
                await _save_chunks(db, rows)
            del rows, native
        if not needs_ocr:
            async with AsyncSessionLocal.begin() as db:
                await db.execute(update(SpaceSource).where(*scope, SpaceSource.status == "syncing").values(
                    status="ready", last_synced_at=datetime.now(timezone.utc),
                ))
            return

        known_pages = set(config.get("ocr_pages", []))
        transient_failure = permanent_failure = False

        async def extract(data, mime, filename=None, page_number=None):
            nonlocal transient_failure, permanent_failure
            if page_number in known_pages:
                return {"text": ""}
            try:
                return await ocr(data, mime, filename=filename, page_number=page_number)
            except Exception as error:
                status = getattr(error, "code", None)
                if isinstance(status, int) and not is_transient_gemini_status(status):
                    permanent_failure = True
                else:
                    transient_failure = True
                raise

        report("checking_ocr")
        parsed = await parse_document_bytes(
            data, file_type, filename, ocr_fn=extract, ocr_max_pages=ocr_max_pages,
            on_progress=report, page_cache=page_cache,
        )
        rows, ocr_embedded_count = await _embedded_chunks(doc_id, [
            chunk for chunk in parsed["chunks"] if chunk.get("metadata", {}).get("ocr_used")
        ], report)
        report("saving")
        pages = sorted(known_pages.union(parsed["ocr_pages"]))
        failed = permanent_failure or transient_failure
        retry = transient_failure and not permanent_failure and not last_attempt
        metadata = {"ocr_used": bool(pages), "ocr_pages": pages, "ocr_warnings": parsed["ocr_warnings"]}
        async with AsyncSessionLocal.begin() as db:
            source = (await db.execute(select(SpaceSource).where(
                *scope, SpaceSource.status == "syncing",
            ).with_for_update())).scalar_one_or_none()
            if source is None:
                return
            next_cfg = {**source.config, **metadata}
            if rows:
                next_cfg["embedded_chunks"] = int(next_cfg.get("embedded_chunks") or 0) + ocr_embedded_count
                next_cfg["total_chunks"] = max(int(next_cfg.get("total_chunks") or 0), len(rows))
            source.config = next_cfg
            source.config.pop("index_progress", None)
            source.status = "queued" if retry else "error" if failed else "ready"
            if failed and not retry:
                source.error_message = "OCR could not finish. Extracted text is still searchable."
            if not failed:
                source.last_synced_at = datetime.now(timezone.utc)
            doc = await db.get(Document, doc_id)
            doc.meta = {**doc.meta, **metadata}
            if rows:
                await db.execute(delete(DocumentChunk).where(
                    DocumentChunk.document_id == doc_id, DocumentChunk.page_number.in_(parsed["ocr_pages"]),
                ))
                await _save_chunks(db, rows)
        if retry:
            raise RuntimeError("OCR temporarily unavailable.")
    except Exception as exc:
        message = _describe_indexing_error(exc)
        logger.warning("File indexing failed for source %s (%s): %s", source_id, type(exc).__name__, exc)
        async with AsyncSessionLocal.begin() as db:
            await db.execute(update(SpaceSource).where(*scope, SpaceSource.status == "syncing").values(
                status="error" if last_attempt else "queued", error_message=message if last_attempt else None,
            ))
        raise
    finally:
        await files.aclose()


async def run_file_index_worker(
    stopped: asyncio.Event,
    *,
    force_stopped: asyncio.Event | None = None,
):
    config = read_ocr_config()
    ocr = create_gemini_ocr(config=config)

    async def process(job):
        source_id = uuid.UUID(job.data["source_id"])
        user_id = uuid.UUID(job.data["user_id"])
        latest = None
        changed = asyncio.Event()

        def report(stage, completed=None, total=None):
            nonlocal latest
            latest = {"stage": stage, "completed": completed, "total": total}
            changed.set()

        async def publish():
            while True:
                await changed.wait()
                changed.clear()
                progress = latest
                try:
                    async with AsyncSessionLocal.begin() as db:
                        await db.execute(update(SpaceSource).where(
                            SpaceSource.id == source_id, SpaceSource.user_id == user_id,
                            SpaceSource.status == "syncing",
                        ).values(config=SpaceSource.config.op("||", return_type=JSONB)(
                            type_coerce({"index_progress": progress}, JSONB),
                        )))
                except Exception as error:
                    logger.warning("Could not publish file progress (%s)", type(error).__name__)
                # Coalesce counters from fast parsing and embedding batches.
                await asyncio.sleep(0.75)

        publisher = asyncio.create_task(publish())
        try:
            await index_space_file(
                source_id, user_id, job.attemptsMade + 1 >= job.opts.get("attempts", 1),
                ocr, config.max_pages, report,
            )
        finally:
            publisher.cancel()
            await asyncio.gather(publisher, return_exceptions=True)

    async def dispatch():
        cursor = None
        while not stopped.is_set():
            try:
                async with AsyncSessionLocal() as db:
                    query = select(SpaceSource.id, SpaceSource.user_id).where(
                        SpaceSource.kind == "file", SpaceSource.status.in_(("queued", "syncing")),
                    ).order_by(SpaceSource.id).limit(100)
                    if cursor is not None:
                        query = query.where(SpaceSource.id > cursor)
                    sources = (await db.execute(query)).all()
                cursor = sources[-1].id if len(sources) == 100 else None
                for source_id, user_id in sources:
                    if stopped.is_set() or not await enqueue_file_index(str(source_id), str(user_id)):
                        break
                    if await file_index_failed(str(source_id)):
                        async with AsyncSessionLocal.begin() as db:
                            await db.execute(update(SpaceSource).where(
                                SpaceSource.id == source_id, SpaceSource.user_id == user_id,
                                SpaceSource.status.in_(("queued", "syncing")),
                            ).values(
                                status="error",
                                error_message="File indexing failed after multiple attempts. Retry indexing to try again.",
                            ))
            except Exception as error:
                logger.warning("File indexing dispatch failed (%s)", type(error).__name__)
            try:
                await asyncio.wait_for(stopped.wait(), timeout=15)
            except TimeoutError:
                pass

    async with asyncio.TaskGroup() as group:
        group.create_task(run_job_worker(
            FILE_JOBS,
            process,
            stopped,
            concurrency=settings.SPACE_FILE_INDEX_CONCURRENCY,
            force_stopped=force_stopped,
        ))
        group.create_task(dispatch())
