"""Persistence for session compaction and the visible document manifest."""
from dataclasses import dataclass
from datetime import datetime
import logging
from typing import Any, Dict, List
import uuid

from sqlalchemy import func, select

from app.db.database import AsyncSessionLocal
from app.db.models import Document, DocumentChunk, Session as DbSession, Space, SpaceSource

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class TurnContext:
    session_id: str
    user_id: str | None
    space_id: str | None

    async def load_summary(self) -> tuple:
        """(summary, until) for this session; ("", None) when there is none or on error."""
        try:
            sid = uuid.UUID(str(self.session_id))
            async with AsyncSessionLocal() as session:
                row = (
                    await session.execute(
                        select(DbSession.context_summary, DbSession.context_summary_until).where(DbSession.id == sid)
                    )
                ).first()
            if row and row[0] and row[1]:
                return row[0], row[1]
        except Exception as e:
            logger.warning(f"Could not load context summary: {e}")
        return "", None

    async def save_summary(self, summary: str, until: datetime) -> bool:
        try:
            sid = uuid.UUID(str(self.session_id))
            async with AsyncSessionLocal() as session:
                row = (await session.execute(select(DbSession).where(DbSession.id == sid))).scalar_one_or_none()
                if not row:
                    return False
                row.context_summary = summary
                row.context_summary_until = until
                await session.commit()
            return True
        except Exception as e:
            logger.warning(f"Could not save context summary: {e}")
            return False

    async def load_scope(self) -> Dict[str, Any]:
        """Loads Space instructions, KB settings, source manifest, chunk stats, and session files."""
        ctx: Dict[str, Any] = {
            "space_name": None,
            "space_instruction": "",
            "space_files": [],
            "space_sources": [],
            "session_files": [],
            "session_docs_meta": [],
            "total_ready_chunks": 0,
            "total_ready_chars": 0,
            "pending_sources": [],
            "failed_sources": [],
            "always_search_kb": True,
            "strict_kb_only": False,
        }
        if not self.user_id:
            return ctx
        try:
            uid = uuid.UUID(str(self.user_id))
            preview_subq = (
                select(func.substr(DocumentChunk.chunk_text, 1, 160))
                .where(DocumentChunk.document_id == Document.id)
                .order_by(DocumentChunk.page_number.asc(), DocumentChunk.created_at.asc(), DocumentChunk.id.asc())
                .limit(1)
                .correlate(Document)
                .scalar_subquery()
            )
            async with AsyncSessionLocal() as db:
                if self.space_id:
                    sp_uuid = uuid.UUID(str(self.space_id))
                    sp = (
                        await db.execute(
                            select(Space).where(Space.id == sp_uuid, Space.user_id == uid)
                        )
                    ).scalar_one_or_none()
                    if sp:
                        ctx["space_name"] = sp.name
                        ctx["space_instruction"] = sp.system_instruction or ""
                        ctx["always_search_kb"] = bool(getattr(sp, "always_search_kb", True))
                        ctx["strict_kb_only"] = bool(getattr(sp, "strict_kb_only", False))

                        doc_stats = (await db.execute(
                            select(
                                Document.id,
                                Document.source_id,
                                Document.source_kind,
                                Document.filename,
                                Document.total_pages,
                                func.count(DocumentChunk.id).label("chunks_count"),
                                func.coalesce(func.sum(func.length(DocumentChunk.chunk_text)), 0).label("total_chars"),
                                preview_subq.label("preview"),
                            )
                            .outerjoin(DocumentChunk, DocumentChunk.document_id == Document.id)
                            .where(Document.space_id == sp_uuid, Document.user_id == uid,
                                   Document.source_kind != "github_file")
                            .group_by(Document.id)
                            .order_by(Document.created_at.desc())
                        )).all()

                        by_source: Dict[str, Dict[str, Any]] = {}
                        space_files: List[str] = []
                        for row in doc_stats:
                            c_count = int(row.chunks_count or 0)
                            c_chars = int(row.total_chars or 0)
                            ctx["total_ready_chunks"] += c_count
                            ctx["total_ready_chars"] += c_chars
                            if row.source_kind == "file":
                                space_files.append(row.filename)
                            if row.source_id:
                                sid_key = str(row.source_id)
                                bucket = by_source.setdefault(sid_key, {
                                    "chunks_count": 0,
                                    "total_pages": 0,
                                    "filenames": [],
                                    "preview": "",
                                })
                                bucket["chunks_count"] += c_count
                                bucket["total_pages"] += int(row.total_pages or 1)
                                bucket["filenames"].append(row.filename)
                                if not bucket["preview"] and row.preview:
                                    bucket["preview"] = " ".join(str(row.preview).split())[:130]
                        ctx["space_files"] = space_files

                        sp_sources = (
                            await db.execute(
                                select(SpaceSource)
                                .where(SpaceSource.space_id == sp_uuid, SpaceSource.user_id == uid)
                                .order_by(SpaceSource.created_at.desc())
                            )
                        ).scalars().all()
                        serialized_sources = []
                        for s in sp_sources:
                            stats = by_source.get(str(s.id), {})
                            s_chunks = int(stats.get("chunks_count") or 0)
                            s_cfg = s.config or {}
                            s_status = s.status
                            if s_status in ("queued", "syncing"):
                                ctx["pending_sources"].append((s.title, s_status))
                            elif s_status == "error" and s_chunks == 0:
                                ctx["failed_sources"].append((s.title, s.error_message or "Indexing failed"))
                            serialized_sources.append({
                                "id": str(s.id),
                                "kind": s.kind,
                                "title": s.title,
                                "status": s_status,
                                "item_count": int(s.item_count or 0),
                                "error_message": s.error_message,
                                "chunks_count": s_chunks,
                                "embedded_chunks": s_cfg.get("embedded_chunks"),
                                "total_pages": int(stats.get("total_pages") or 1),
                                "filenames": stats.get("filenames") or [],
                                "preview": stats.get("preview") or "",
                                "config": s_cfg,
                            })
                        ctx["space_sources"] = serialized_sources

                if self.session_id:
                    sess_uuid = uuid.UUID(str(self.session_id))
                    sess_rows = (await db.execute(
                        select(
                            Document.filename,
                            Document.total_pages,
                            func.count(DocumentChunk.id).label("chunks_count"),
                            func.coalesce(func.sum(func.length(DocumentChunk.chunk_text)), 0).label("total_chars"),
                            preview_subq.label("preview"),
                        )
                        .outerjoin(DocumentChunk, DocumentChunk.document_id == Document.id)
                        .where(Document.session_id == sess_uuid, Document.user_id == uid)
                        .group_by(Document.id)
                        .order_by(Document.created_at.desc())
                    )).all()
                    ctx["session_files"] = [r.filename for r in sess_rows]
                    for r in sess_rows:
                        c_count = int(r.chunks_count or 0)
                        ctx["total_ready_chunks"] += c_count
                        ctx["total_ready_chars"] += int(r.total_chars or 0)
                        ctx["session_docs_meta"].append({
                            "filename": r.filename,
                            "total_pages": int(r.total_pages or 1),
                            "chunks_count": c_count,
                            "preview": " ".join(str(r.preview).split())[:130] if r.preview else "",
                        })
        except Exception as exc:
            logger.warning("Failed to fetch space/session context: %s", exc)
        return ctx
