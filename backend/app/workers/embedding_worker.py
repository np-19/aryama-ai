"""PostgreSQL NULL vectors are the durable backlog. Only IDs travel through Redis."""
import asyncio
import logging
import math
from uuid import UUID

from bullmq.custom_errors import UnrecoverableError
from sqlalchemy import func, select, update

from app.core import embedding_quota
from app.core.embeddings import get_embedding
from app.core.jobs import EMBEDDING_JOBS, enqueue_embedding, run_job_worker
from app.db.database import AsyncSessionLocal
from app.db.models import Document, SpaceSource, DocumentChunk, EpisodeSummary, Session, SessionSummary, Space, User, UserMemory

logger = logging.getLogger(__name__)
MODELS = {"memory": UserMemory, "episode": EpisodeSummary, "summary": SessionSummary, "chunk": DocumentChunk}


def eligible(model):
    filters = [model.embedding.is_(None)]
    if model != DocumentChunk:
        allowed = select(User.id).where(User.memory_enabled.is_(True))
        if model == UserMemory:
            allowed = allowed.where(User.memory_learning.is_(True) | (UserMemory.source_type == "explicit"))
            filters.append(UserMemory.space_id.is_(None) | UserMemory.space_id.in_(
                select(Space.id).where(Space.memory_mode != "off")))
            filters.extend([UserMemory.status.in_(("active", "pending", "inactive_branch")),
                            UserMemory.expires_at.is_(None) | (UserMemory.expires_at > func.now())])
        else:
            allowed = allowed.where(User.memory_learning.is_(True))
            filters.append(model.session_id.in_(select(Session.id).where(
                Session.memory_excluded.is_(False), Session.temporary_until.is_(None),
                Session.space_id.is_(None) | Session.space_id.in_(select(Space.id).where(Space.memory_mode != "off")))))
        filters.append(model.user_id.in_(allowed.correlate(model)))
    return filters


async def enqueue_missing():
    counts = {}
    delay = math.ceil(await embedding_quota.remaining() * 1000)
    for kind, model in MODELS.items():
        after = None
        counts[kind] = 0
        while True:
            query = select(model.id).where(*eligible(model)).order_by(model.id).limit(200)
            if after is not None:
                query = query.where(model.id > after)
            async with AsyncSessionLocal() as db:
                ids = (await db.scalars(query)).all()
            if not ids:
                break
            for offset in range(0, len(ids), 10):
                await asyncio.gather(*(enqueue_embedding(kind, str(key), delay) for key in ids[offset:offset+10]))
            counts[kind] += len(ids)
            after = ids[-1]
    return counts


async def input_text(db, row):
    if isinstance(row, DocumentChunk):
        return row.chunk_text[:2400].strip()
    if isinstance(row, UserMemory):
        return row.fact_content.strip()
    if isinstance(row, SessionSummary):
        title = await db.scalar(select(Session.title).where(Session.id == row.session_id))
        return f"{title}\n{row.summary_content}".strip()
    return row.summary_content.strip()


class RetryEmbedding(Exception):
    def __init__(self, wait):
        super().__init__("Embedding unavailable")
        self.delay_ms = math.ceil(wait * 1000)


async def process_embedding(job):
    model = MODELS[job.name]
    key = UUID(job.data["id"])
    target = select(model).where(model.id == key, *eligible(model))
    async with AsyncSessionLocal() as db:
        row = await db.scalar(target)
        if row is None:
            return  # deleted, disabled, expired or already persisted
        text = await input_text(db, row)
    if not text:
        raise UnrecoverableError("Empty embedding input")
    if wait := await embedding_quota.remaining():
        raise RetryEmbedding(wait)
    vector = await get_embedding(text)
    if not vector:
        raise RetryEmbedding(await embedding_quota.remaining())
    if len(vector) != 1024 or not all(math.isfinite(x) and abs(x) <= 65504 for x in vector):
        raise RetryEmbedding(0)

    # Never hold a connection during inference. Recheck after edits and races.
    async with AsyncSessionLocal.begin() as db:
        source = None
        if model == DocumentChunk:
            # Match OCR's source-before-chunk lock order.
            source = await db.scalar(select(SpaceSource).join(Document, Document.source_id == SpaceSource.id)
                                     .where(Document.id == row.document_id, SpaceSource.kind == "file")
                                     .with_for_update(of=SpaceSource))
        row = await db.scalar(target.with_for_update())
        if row is None:
            return
        if await input_text(db, row) != text:
            raise RetryEmbedding(0)
        values = {"embedding": vector}
        if hasattr(model, "updated_at"):
            values["updated_at"] = model.updated_at  # preserve content recency
        await db.execute(update(model).where(model.id == key).values(**values))
        if source is not None:
            embedded, total = (await db.execute(
                select(func.count(DocumentChunk.embedding), func.count())
                .where(DocumentChunk.document_id == row.document_id)
            )).one()
            config = dict(source.config, embedded_chunks=embedded, total_chunks=total)
            if embedded == total:
                config.pop("embedding_warning", None)
            source.config = config
    # BullMQ acknowledges only after the transaction above commits.


async def recover(stopped):
    while not stopped.is_set():
        try:
            await enqueue_missing()
        except Exception:
            logger.exception("Embedding queue recovery failed, retrying in 60 seconds")
        try:
            await asyncio.wait_for(stopped.wait(), 60)
        except TimeoutError:
            pass


async def run_embeddings(stopped, force_stopped):
    async with asyncio.TaskGroup() as tasks:
        tasks.create_task(recover(stopped))
        tasks.create_task(run_job_worker(EMBEDDING_JOBS, process_embedding, stopped,
                                        force_stopped=force_stopped))
