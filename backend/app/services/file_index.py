"""Persist Space uploads and index their text in the background."""
import asyncio
import hashlib
import logging
import uuid
from datetime import datetime, timezone

from sqlalchemy import delete, select, type_coerce, update
from sqlalchemy.dialects.postgresql import JSONB

from app.core.config import settings
from app.core.embeddings import _cloudflare_configured
from app.core.jobs import FILE_JOBS, enqueue_file_index, file_index_failed, run_job_worker
from app.core.retry import is_transient_gemini_status
from app.db.database import AsyncSessionLocal
from app.db.models import Document, DocumentChunk, SpaceSource
from app.services.attachment_storage import read_attachment, save_attachment
from app.services.document_ingest import _embed_chunks_concurrently, parse_document_bytes
from app.services.ocr import IMAGE_DOC_EXTENSIONS, create_gemini_ocr, read_ocr_config

logger = logging.getLogger(__name__)


async def stage_space_file(db, user_id, space_id, filename, file_type, data, storage_keys):
    source = SpaceSource(
        id=uuid.uuid4(), user_id=user_id, space_id=space_id, kind="file",
        title=filename[:255], config={"file_type": file_type}, status="queued",
    )
    stored = await save_attachment(filename, data, namespace="documents")
    storage_keys.append(stored["storage_key"])
    doc = Document(
        id=uuid.uuid4(), user_id=user_id, space_id=space_id, source_id=source.id,
        source_kind="file", filename=filename[:255], file_type=file_type,
        storage_key=stored["storage_key"], total_pages=1,
        content_hash=hashlib.sha256(data).hexdigest(),
    )
    db.add(source)
    await db.flush()
    db.add(doc)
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
        embedded_count, _ = await _embed_chunks_concurrently(
            rows, on_progress=lambda completed, total: report("embedding", completed, total),
        )
    return rows, embedded_count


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
        doc_info = (doc.id, doc.filename, doc.file_type, doc.storage_key) if doc else None
        await db.commit()

    try:
        if doc_info is None:
            raise RuntimeError("Missing stored file.")
        doc_id, filename, file_type, storage_key = doc_info
        report("reading")
        data = await read_attachment({"storage_key": storage_key})
        needs_ocr = ocr is not None and (file_type == "pdf" or file_type in IMAGE_DOC_EXTENSIONS)
        if not config.get("native_indexed"):
            report("extracting")
            native = await parse_document_bytes(data, file_type, filename, on_progress=report)
            rows, embedded_count = await _embedded_chunks(doc_id, native["chunks"], report)
            embedding_warning = None
            if rows and _cloudflare_configured() and embedded_count == 0:
                if not last_attempt:
                    raise RuntimeError("Embedding generation failed for all chunks.")
                embedding_warning = "Semantic embeddings could not be generated; keyword search only."
                logger.warning("Marking %s ready on final attempt with 0/%d embeddings.", filename, len(rows))
            elif rows and 0 < embedded_count < len(rows):
                embedding_warning = f"Embedded {embedded_count} of {len(rows)} chunks; remaining chunks use keyword search."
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
                if embedding_warning:
                    next_cfg["embedding_warning"] = embedding_warning
                next_cfg.pop("index_progress", None)
                source.config = next_cfg
                source.item_count = 1
                if not needs_ocr:
                    source.status = "ready"
                    source.last_synced_at = datetime.now(timezone.utc)
                    if native["ocr_warnings"]:
                        source.config = {**source.config, "ocr_warnings": native["ocr_warnings"]}
                await db.execute(update(Document).where(Document.id == doc_id).values(total_pages=native["total_pages"]))
                db.add_all(rows)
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
            on_progress=report,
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
                db.add_all(rows)
        if retry:
            raise RuntimeError("OCR temporarily unavailable.")
    except Exception:
        async with AsyncSessionLocal.begin() as db:
            await db.execute(update(SpaceSource).where(*scope, SpaceSource.status == "syncing").values(
                status="error" if last_attempt else "queued", error_message="File indexing failed." if last_attempt else None,
            ))
        raise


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
                            ).values(status="error", error_message="File indexing failed."))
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
