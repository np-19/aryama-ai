import asyncio
import logging
import re
import uuid
from typing import List, Dict, Any, Literal, Optional
from pydantic import BaseModel, Field
from sqlalchemy import select, or_, func, text, case
from sqlalchemy.ext.asyncio import AsyncSession

from app.orchestrator.registry import tool_registry
from app.db.models import DocumentChunk, Document, SpaceSource
from app.core.embeddings import get_embedding
from app.services.hybrid_search import escape_like, rrf_merge, is_symbol_heavy_query

logger = logging.getLogger(__name__)

MAX_SEMANTIC_DISTANCE = 0.78
MAX_HIT_CHARS = 2400

_STOPWORDS = {
    "what", "when", "where", "which", "who", "whom", "whose", "why", "how",
    "the", "and", "for", "with", "from", "that", "this", "these", "those",
    "into", "about", "between", "compare", "difference", "differences",
    "explain", "tell", "does", "have", "has", "had", "are", "was", "were",
    "is", "be", "been", "being", "can", "could", "would", "should", "will",
    "you", "your", "my", "our", "their", "they", "them", "its", "it",
    "please", "help", "me", "us", "summarize", "summary", "overview",
    "describe", "based", "using", "use", "used", "uploaded", "upload",
    "file", "files", "document", "documents", "doc", "docs", "source",
    "sources", "space", "context", "available", "draft", "write", "make",
    "give", "show", "list", "find", "check", "look", "read", "all", "any",
    "some", "notes", "note", "repo", "github", "page", "pages", "url", "urls",
}


def _extract_keyword_terms(query: str, max_terms: int = 10) -> List[str]:
    """Extracts meaningful technical and domain tokens for hybrid matching."""
    raw_tokens = re.findall(r"[A-Za-z0-9_+.#-]{2,}", query or "")
    seen = set()
    terms: List[str] = []
    for tok in raw_tokens:
        cleaned = tok.strip(".,:;!?")
        if len(cleaned) < 2:
            continue
        low = cleaned.lower()
        if low in _STOPWORDS or low in seen:
            continue
        seen.add(low)
        terms.append(cleaned)
    terms.sort(key=lambda t: (1 if is_symbol_heavy_query(t) else 0, min(len(t), 16)), reverse=True)
    return terms[:max_terms]


def _build_scope_filter(
    user_id: Optional[str],
    session_id: Optional[str],
    space_id: Optional[str],
    document_name: Optional[str] = None,
    source_kind: Optional[str] = None,
    path_prefix: Optional[str] = None,
):
    scope_clauses = []
    if space_id:
        try:
            scope_clauses.append(Document.space_id == uuid.UUID(str(space_id)))
        except ValueError:
            pass
    if session_id:
        try:
            scope_clauses.append(Document.session_id == uuid.UUID(str(session_id)))
        except ValueError:
            pass

    if not scope_clauses:
        scope_clauses.append(Document.space_id.is_(None) & Document.session_id.is_(None))

    base_filter = or_(*scope_clauses) & (Document.source_kind != "github_file")
    if user_id:
        try:
            base_filter = base_filter & (Document.user_id == uuid.UUID(str(user_id)))
        except ValueError:
            pass

    if document_name and document_name.strip():
        escaped_doc = escape_like(document_name.strip())
        base_filter = base_filter & or_(
            Document.filename.ilike(f"%{escaped_doc}%", escape="\\"),
            SpaceSource.title.ilike(f"%{escaped_doc}%", escape="\\"),
            Document.external_path.ilike(f"%{escaped_doc}%", escape="\\"),
        )

    if source_kind and source_kind.strip():
        sk = source_kind.strip().lower()
        if sk in ("github_repo", "github"):
            base_filter = base_filter & Document.source_kind.in_(["github_issue", "github_pr"])
        else:
            base_filter = base_filter & (Document.source_kind == sk)

    if path_prefix and path_prefix.strip():
        prefix = path_prefix.strip().lstrip("/")
        escaped_pref = escape_like(prefix)
        base_filter = base_filter & func.coalesce(Document.external_path, Document.filename).ilike(
            f"{escaped_pref}%", escape="\\"
        )

    return base_filter


def _row_to_hit(row, score: float) -> Dict[str, Any]:
    c_meta = row.chunk_meta if isinstance(getattr(row, "chunk_meta", None), dict) else {}
    d_meta = row.doc_meta if isinstance(getattr(row, "doc_meta", None), dict) else {}
    return {
        "id": str(row.id),
        "document": row.filename,
        "page": row.page_number,
        "content": row.chunk_text,
        "score": score,
        "source_kind": getattr(row, "source_kind", None) or "file",
        "source_title": getattr(row, "source_title", None),
        "external_path": getattr(row, "external_path", None),
        "canonical_url": c_meta.get("url") or getattr(row, "canonical_url", None),
        "start_line": c_meta.get("start_line") if isinstance(c_meta.get("start_line"), int) else None,
        "end_line": c_meta.get("end_line") if isinstance(c_meta.get("end_line"), int) else None,
        "ocr_used": bool(c_meta.get("ocr_used") or d_meta.get("ocr_used")),
    }


def _format_hit_out(r: Dict[str, Any], *, max_chars: int = MAX_HIT_CHARS) -> Dict[str, Any]:
    content = r["content"] or ""
    hit_out: Dict[str, Any] = {
        "document": r["document"],
        "page": r["page"],
        "content": content[:max_chars] + ("..." if len(content) > max_chars else ""),
        "score": r.get("score", 1.0),
        "source_kind": r.get("source_kind", "file"),
    }
    if r.get("source_title"):
        hit_out["source_title"] = r["source_title"]
    if r.get("external_path"):
        hit_out["path"] = r["external_path"]
    if r.get("canonical_url"):
        hit_out["url"] = r["canonical_url"]
    if r.get("start_line") is not None:
        hit_out["start_line"] = r["start_line"]
    if r.get("end_line") is not None:
        hit_out["end_line"] = r["end_line"]
    if r.get("ocr_used"):
        hit_out["ocr_used"] = True
    return hit_out


class FileSearchInput(BaseModel):
    query: str = Field(description="What to look for.")
    top_k: int = Field(default=5, ge=1, le=10, description="Passages to return.")
    document_name: Optional[str] = Field(
        default=None,
        description="Only search this document or filename."
    )
    source_kind: Optional[Literal["file", "note", "url", "github_repo", "github_file", "github_issue", "github_pr"]] = Field(
        default=None,
        description="Optional filter by source kind."
    )
    path_prefix: Optional[str] = Field(
        default=None,
        description="Optional path prefix filter (e.g. backend/src/)."
    )


@tool_registry.register(
    name="search_knowledge_base",
    scope="documents",
    description=(
        "Search sources attached to this Space or chat (files, notes, web URLs, and synced GitHub issues/PRs). For code use github_search_code."
    ),
    parameters_model=FileSearchInput,
    is_safe=True,
    timeout_seconds=10.0
)
async def search_knowledge_base(
    query: str,
    top_k: int = 5,
    document_name: Optional[str] = None,
    source_kind: Optional[str] = None,
    path_prefix: Optional[str] = None,
    db: Optional[AsyncSession] = None,
    user_id: Optional[str] = None,
    session_id: Optional[str] = None,
    space_id: Optional[str] = None,
    **kwargs
) -> List[Dict[str, Any]]:
    if not db:
        return [{"message": "Knowledge base search requires active database session."}]

    try:
        base_filter = _build_scope_filter(
            user_id=user_id,
            session_id=session_id,
            space_id=space_id,
            document_name=document_name,
            source_kind=source_kind,
            path_prefix=path_prefix,
        )

        clean_q = (query or "").strip()
        query_vector = None
        if source_kind == "github_file":
            return [{"message": "Search repository files with github_search_code."}]
        if clean_q and not (source_kind or "").startswith("github"):
            try:
                query_vector = await asyncio.wait_for(get_embedding(clean_q), timeout=2.5)
            except Exception as emb_err:
                logger.warning("KB query embedding skipped (%s)", type(emb_err).__name__)

        vec_rows: List[Dict[str, Any]] = []
        fts_rows: List[Dict[str, Any]] = []
        seen_fts_ids: set[str] = set()

        # 1. Semantic Vector Search (isolated in savepoint so errors never abort lexical search)
        if query_vector is not None:
            try:
                async with db.begin_nested():
                    await db.execute(text("SET LOCAL hnsw.iterative_scan = relaxed_order;"))
            except Exception as scan_err:
                logger.warning("Could not set hnsw.iterative_scan (%s)", type(scan_err).__name__)

            dist_expr = DocumentChunk.embedding.cosine_distance(query_vector)
            vec_stmt = (
                select(
                    DocumentChunk.id,
                    DocumentChunk.chunk_text,
                    DocumentChunk.page_number,
                    DocumentChunk.meta.label("chunk_meta"),
                    Document.filename,
                    Document.source_kind,
                    Document.external_path,
                    Document.canonical_url,
                    Document.meta.label("doc_meta"),
                    SpaceSource.title.label("source_title"),
                    dist_expr.label("distance"),
                )
                .join(Document, DocumentChunk.document_id == Document.id)
                .outerjoin(SpaceSource, Document.source_id == SpaceSource.id)
                .where(
                    base_filter
                    & (DocumentChunk.embedding.isnot(None))
                    & (dist_expr <= MAX_SEMANTIC_DISTANCE)
                )
                .order_by(dist_expr.asc())
                .limit(top_k * 2)
            )
            try:
                async with db.begin_nested():
                    for row in (await db.execute(vec_stmt)).fetchall():
                        vec_rows.append(_row_to_hit(row, round(max(0.0, 1.0 - float(row.distance)), 4)))
            except Exception as vec_err:
                logger.warning("Vector KB search failed (%s): %s", type(vec_err).__name__, vec_err)

        # 2. Full-Text Search (strict websearch_to_tsquery, then relaxed OR query)
        kw_terms = _extract_keyword_terms(clean_q) if clean_q else []
        if clean_q:
            try:
                doc_tsquery = (
                    func.websearch_to_tsquery("english", clean_q)
                    .op("||")(func.websearch_to_tsquery("simple", clean_q))
                )
                fts_stmt = (
                    select(
                        DocumentChunk.id,
                        DocumentChunk.chunk_text,
                        DocumentChunk.page_number,
                        DocumentChunk.meta.label("chunk_meta"),
                        Document.filename,
                        Document.source_kind,
                        Document.external_path,
                        Document.canonical_url,
                        Document.meta.label("doc_meta"),
                        SpaceSource.title.label("source_title"),
                        func.ts_rank_cd(
                            DocumentChunk.search_vector,
                            doc_tsquery,
                            32
                        ).label("fts_rank")
                    )
                    .join(Document, DocumentChunk.document_id == Document.id)
                    .outerjoin(SpaceSource, Document.source_id == SpaceSource.id)
                    .where(
                        base_filter &
                        (DocumentChunk.search_vector.op("@@")(doc_tsquery))
                    )
                    .order_by(text("fts_rank DESC"))
                    .limit(top_k * 2)
                )
                async with db.begin_nested():
                    for row in (await db.execute(fts_stmt)).fetchall():
                        hit = _row_to_hit(row, 1.0)
                        seen_fts_ids.add(hit["id"])
                        fts_rows.append(hit)
            except Exception as fts_err:
                logger.warning("Strict FTS KB search failed (%s): %s", type(fts_err).__name__, fts_err)

            if len(fts_rows) < top_k and kw_terms:
                or_terms = [re.sub(r"[^A-Za-z0-9_+#.-]", "", t) for t in kw_terms]
                or_terms = [t for t in or_terms if len(t) >= 2]
                if or_terms:
                    or_expr = " OR ".join(or_terms[:10])
                    try:
                        relaxed_tsquery = (
                            func.websearch_to_tsquery("english", or_expr)
                            .op("||")(func.websearch_to_tsquery("simple", or_expr))
                        )
                        relaxed_stmt = (
                            select(
                                DocumentChunk.id,
                                DocumentChunk.chunk_text,
                                DocumentChunk.page_number,
                                DocumentChunk.meta.label("chunk_meta"),
                                Document.filename,
                                Document.source_kind,
                                Document.external_path,
                                Document.canonical_url,
                                Document.meta.label("doc_meta"),
                                SpaceSource.title.label("source_title"),
                                func.ts_rank_cd(
                                    DocumentChunk.search_vector,
                                    relaxed_tsquery,
                                    32
                                ).label("fts_rank")
                            )
                            .join(Document, DocumentChunk.document_id == Document.id)
                            .outerjoin(SpaceSource, Document.source_id == SpaceSource.id)
                            .where(
                                base_filter &
                                (DocumentChunk.search_vector.op("@@")(relaxed_tsquery))
                            )
                            .order_by(text("fts_rank DESC"))
                            .limit(top_k * 2)
                        )
                        async with db.begin_nested():
                            for row in (await db.execute(relaxed_stmt)).fetchall():
                                hit = _row_to_hit(row, 0.9)
                                if hit["id"] not in seen_fts_ids:
                                    seen_fts_ids.add(hit["id"])
                                    fts_rows.append(hit)
                    except Exception as rel_err:
                        logger.warning("Relaxed OR FTS KB search failed (%s): %s", type(rel_err).__name__, rel_err)

        # 3. Ranked ILIKE fallback when FTS returns fewer than top_k hits
        if len(fts_rows) < top_k and clean_q and kw_terms:
            kw_clauses = [DocumentChunk.chunk_text.ilike(f"%{escape_like(clean_q)}%", escape="\\")]
            score_parts = []
            for term in kw_terms:
                escaped = escape_like(term)
                cond = DocumentChunk.chunk_text.ilike(f"%{escaped}%", escape="\\")
                kw_clauses.append(cond)
                score_parts.append(case((cond, 1), else_=0))

            match_score = sum(score_parts) if score_parts else case((kw_clauses[0], 1), else_=0)
            kw_stmt = (
                select(
                    DocumentChunk.id,
                    DocumentChunk.chunk_text,
                    DocumentChunk.page_number,
                    DocumentChunk.meta.label("chunk_meta"),
                    Document.filename,
                    Document.source_kind,
                    Document.external_path,
                    Document.canonical_url,
                    Document.meta.label("doc_meta"),
                    SpaceSource.title.label("source_title"),
                )
                .join(Document, DocumentChunk.document_id == Document.id)
                .outerjoin(SpaceSource, Document.source_id == SpaceSource.id)
                .where(base_filter & or_(*kw_clauses))
                .order_by(match_score.desc(), DocumentChunk.page_number.asc())
                .limit(top_k * 2)
            )
            try:
                async with db.begin_nested():
                    for row in (await db.execute(kw_stmt)).fetchall():
                        hit = _row_to_hit(row, 0.8)
                        if hit["id"] not in seen_fts_ids:
                            seen_fts_ids.add(hit["id"])
                            fts_rows.append(hit)
            except Exception as ilike_err:
                logger.warning("ILIKE KB fallback failed (%s): %s", type(ilike_err).__name__, ilike_err)

        # Fuse via RRF
        is_sym = is_symbol_heavy_query(clean_q)
        w_fts = 1.5 if is_sym else 0.9
        w_vec = 0.8 if is_sym else 1.3

        fused = rrf_merge(
            vec_items=vec_rows,
            fts_items=fts_rows,
            key_fn=lambda x: str(x["id"]),
            w_vec=w_vec,
            w_fts=w_fts,
            top_k=top_k
        )

        merged = [_format_hit_out(item["vec_item"] or item["fts_item"]) for item in fused]
        if not merged:
            return [{"message": f"No relevant content found matching '{query}' in this Space or session's sources."}]

        return merged[:top_k]
    except Exception as e:
        logger.warning("Document search error (%s): %s", type(e).__name__, e)
        return [{"error": f"Document search error: {str(e)}"}]


async def load_scoped_chunks(
    db: AsyncSession,
    *,
    user_id: Optional[str],
    session_id: Optional[str],
    space_id: Optional[str],
    document_name: Optional[str] = None,
    page_start: Optional[int] = None,
    page_end: Optional[int] = None,
    chunk_offset: int = 0,
    max_chunks: int = 8,
    max_total_chars: int = 14_000,
) -> List[Dict[str, Any]]:
    """Loads ordered chunks from Space/session documents within a character budget."""
    base_filter = _build_scope_filter(
        user_id=user_id,
        session_id=session_id,
        space_id=space_id,
        document_name=document_name,
    )
    if page_start is not None:
        base_filter = base_filter & (DocumentChunk.page_number >= int(page_start))
    if page_end is not None:
        base_filter = base_filter & (DocumentChunk.page_number <= int(page_end))

    stmt = (
        select(
            DocumentChunk.id,
            DocumentChunk.chunk_text,
            DocumentChunk.page_number,
            DocumentChunk.meta.label("chunk_meta"),
            Document.filename,
            Document.source_kind,
            Document.external_path,
            Document.canonical_url,
            Document.meta.label("doc_meta"),
            SpaceSource.title.label("source_title"),
        )
        .join(Document, DocumentChunk.document_id == Document.id)
        .outerjoin(SpaceSource, Document.source_id == SpaceSource.id)
        .where(base_filter)
        .order_by(
            Document.created_at.asc(),
            DocumentChunk.page_number.asc(),
            DocumentChunk.created_at.asc(),
            DocumentChunk.id.asc(),
        )
        .offset(max(0, int(chunk_offset)))
        .limit(max(1, int(max_chunks)))
    )
    rows = (await db.execute(stmt)).fetchall()
    out: List[Dict[str, Any]] = []
    used_chars = 0
    for idx, row in enumerate(rows):
        hit = _format_hit_out(_row_to_hit(row, 1.0))
        hit["chunk_index"] = chunk_offset + idx
        c_len = len(hit["content"])
        if out and used_chars + c_len > max_total_chars:
            break
        used_chars += c_len
        out.append(hit)
    return out


async def sample_overview_chunks(
    db: AsyncSession,
    *,
    user_id: Optional[str],
    session_id: Optional[str],
    space_id: Optional[str],
    per_doc_chunks: int = 2,
    max_chunks: int = 8,
    max_total_chars: int = 14_000,
) -> List[Dict[str, Any]]:
    """Samples the opening chunks from each document in scope for broad overview/summary queries."""
    base_filter = _build_scope_filter(
        user_id=user_id,
        session_id=session_id,
        space_id=space_id,
    )
    doc_ids = list((await db.scalars(
        select(Document.id)
        .outerjoin(SpaceSource, Document.source_id == SpaceSource.id)
        .where(base_filter)
        .order_by(Document.created_at.asc())
        .limit(max_chunks)
    )).all())
    if not doc_ids:
        return []

    out: List[Dict[str, Any]] = []
    used_chars = 0
    for doc_id in doc_ids:
        if len(out) >= max_chunks:
            break
        stmt = (
            select(
                DocumentChunk.id,
                DocumentChunk.chunk_text,
                DocumentChunk.page_number,
                DocumentChunk.meta.label("chunk_meta"),
                Document.filename,
                Document.source_kind,
                Document.external_path,
                Document.canonical_url,
                Document.meta.label("doc_meta"),
                SpaceSource.title.label("source_title"),
            )
            .join(Document, DocumentChunk.document_id == Document.id)
            .outerjoin(SpaceSource, Document.source_id == SpaceSource.id)
            .where(Document.id == doc_id)
            .order_by(DocumentChunk.page_number.asc(), DocumentChunk.created_at.asc(), DocumentChunk.id.asc())
            .limit(per_doc_chunks)
        )
        for row in (await db.execute(stmt)).fetchall():
            if len(out) >= max_chunks:
                break
            hit = _format_hit_out(_row_to_hit(row, 1.0))
            c_len = len(hit["content"])
            if out and used_chars + c_len > max_total_chars:
                return out
            used_chars += c_len
            out.append(hit)
    return out


class ReadSpaceSourceInput(BaseModel):
    document_name: Optional[str] = Field(
        default=None,
        description="Filename or source title to read. Omit to list sources when multiple exist, or read the only source."
    )
    page_start: Optional[int] = Field(default=None, ge=1, description="Optional 1-based start page.")
    page_end: Optional[int] = Field(default=None, ge=1, description="Optional 1-based end page.")
    chunk_offset: int = Field(default=0, ge=0, description="Zero-based chunk offset for pagination.")
    max_chunks: int = Field(default=6, ge=1, le=12, description="Maximum chunks to return (default 6, max 12).")


@tool_registry.register(
    name="read_space_source",
    scope="documents",
    description=(
        "Read ordered passages or specific pages from a Space/session file, note, or URL source (best for summaries, overviews, and reading sections sequentially)."
    ),
    parameters_model=ReadSpaceSourceInput,
    is_safe=True,
    timeout_seconds=8.0,
)
async def read_space_source(
    document_name: Optional[str] = None,
    page_start: Optional[int] = None,
    page_end: Optional[int] = None,
    chunk_offset: int = 0,
    max_chunks: int = 6,
    db: Optional[AsyncSession] = None,
    user_id: Optional[str] = None,
    session_id: Optional[str] = None,
    space_id: Optional[str] = None,
    **kwargs,
) -> Dict[str, Any]:
    if not db:
        return {"error": "Reading Space sources requires an active database session."}

    try:
        base_filter = _build_scope_filter(
            user_id=user_id,
            session_id=session_id,
            space_id=space_id,
            document_name=document_name,
        )
        doc_rows = (await db.execute(
            select(
                Document.id,
                Document.filename,
                Document.source_kind,
                Document.total_pages,
                SpaceSource.title.label("source_title"),
                SpaceSource.status.label("source_status"),
                SpaceSource.error_message.label("source_error"),
                func.count(DocumentChunk.id).label("chunks_count"),
            )
            .outerjoin(SpaceSource, Document.source_id == SpaceSource.id)
            .outerjoin(DocumentChunk, DocumentChunk.document_id == Document.id)
            .where(base_filter)
            .group_by(Document.id, SpaceSource.title, SpaceSource.status, SpaceSource.error_message)
            .order_by(Document.created_at.desc())
        )).all()

        if not doc_rows:
            if document_name and space_id:
                try:
                    sid = uuid.UUID(str(space_id))
                    escaped = escape_like(document_name.strip())
                    src_row = (await db.execute(
                        select(SpaceSource.title, SpaceSource.status, SpaceSource.error_message)
                        .where(SpaceSource.space_id == sid, SpaceSource.title.ilike(f"%{escaped}%", escape="\\"))
                        .limit(1)
                    )).first()
                    if src_row:
                        return {
                            "document": src_row.title,
                            "status": src_row.status,
                            "message": src_row.error_message or f"Source '{src_row.title}' is currently '{src_row.status}' and has no indexed text yet.",
                        }
                except ValueError:
                    pass
            return {"error": f"No matching source found{f' for {document_name!r}' if document_name else ''}."}

        if not document_name and len(doc_rows) > 1:
            return {
                "multiple_sources": True,
                "message": "Multiple sources are attached. Pass 'document_name' to read a specific source.",
                "available_sources": [
                    {
                        "document": r.filename,
                        "source_title": r.source_title or r.filename,
                        "source_kind": r.source_kind,
                        "status": r.source_status or "ready",
                        "total_pages": int(r.total_pages or 1),
                        "chunks_count": int(r.chunks_count or 0),
                    }
                    for r in doc_rows
                ],
            }

        target = doc_rows[0]
        if int(target.chunks_count or 0) == 0:
            status = target.source_status or "empty"
            return {
                "document": target.filename,
                "source_title": target.source_title or target.filename,
                "source_kind": target.source_kind,
                "status": status,
                "total_pages": int(target.total_pages or 1),
                "total_chunks": 0,
                "passages": [],
                "message": target.source_error or f"'{target.source_title or target.filename}' is currently '{status}' and has no indexed passages yet.",
            }

        count_filter = DocumentChunk.document_id == target.id
        if page_start is not None:
            count_filter = count_filter & (DocumentChunk.page_number >= int(page_start))
        if page_end is not None:
            count_filter = count_filter & (DocumentChunk.page_number <= int(page_end))
        total_matching = int((await db.scalar(select(func.count(DocumentChunk.id)).where(count_filter))) or 0)

        passages = await load_scoped_chunks(
            db,
            user_id=user_id,
            session_id=session_id,
            space_id=space_id,
            document_name=target.filename,
            page_start=page_start,
            page_end=page_end,
            chunk_offset=chunk_offset,
            max_chunks=max_chunks,
        )
        next_offset = chunk_offset + len(passages)
        has_more = next_offset < total_matching
        return {
            "document": target.filename,
            "source_title": target.source_title or target.filename,
            "source_kind": target.source_kind,
            "status": target.source_status or "ready",
            "total_pages": int(target.total_pages or 1),
            "total_chunks": total_matching,
            "returned_chunks": len(passages),
            "has_more": has_more,
            "next_chunk_offset": next_offset if has_more else None,
            "passages": passages,
        }
    except Exception as exc:
        logger.warning("read_space_source error (%s): %s", type(exc).__name__, exc)
        return {"error": f"Could not read source: {str(exc)}"}
