import re
import uuid
from typing import List, Dict, Any, Optional
from pydantic import BaseModel, Field
from sqlalchemy import select, or_, func, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.orchestrator.registry import tool_registry
from app.db.models import DocumentChunk, Document
from app.core.embeddings import get_embedding
from app.services.hybrid_search import rrf_merge, is_symbol_heavy_query

MAX_SEMANTIC_DISTANCE = 0.72
_STOPWORDS = {
    "what", "when", "where", "which", "who", "whom", "whose", "why", "how",
    "the", "and", "for", "with", "from", "that", "this", "these", "those",
    "into", "about", "between", "compare", "difference", "differences",
    "explain", "tell", "does", "have", "has", "had", "are", "was", "were",
}

def _extract_keyword_terms(query: str) -> List[str]:
    """Extracts meaningful technical tokens (including symbols like B++) for hybrid matching."""
    raw_tokens = re.findall(r"[A-Za-z0-9_+.#-]{2,}", query or "")
    seen = set()
    terms: List[str] = []
    for tok in raw_tokens:
        low = tok.lower()
        if low in _STOPWORDS or low in seen:
            continue
        seen.add(low)
        terms.append(tok)
    return terms[:5]

class FileSearchInput(BaseModel):
    query: str = Field(description="The semantic or keyword query to search across Space or session documents.")
    top_k: int = Field(default=5, ge=1, le=10, description="Max number of document chunks to retrieve.")
    document_name: Optional[str] = Field(
        default=None,
        description="Optional filename filter if searching inside a specific document."
    )

@tool_registry.register(
    name="search_knowledge_base",
    description=(
        "Searches documents uploaded to the current Space or attached to this chat session "
        "using hybrid vector + keyword search, returning exact page citations."
    ),
    parameters_model=FileSearchInput,
    is_safe=True,
    timeout_seconds=6.0
)
async def search_knowledge_base(
    query: str,
    top_k: int = 5,
    document_name: Optional[str] = None,
    db: Optional[AsyncSession] = None,
    user_id: Optional[str] = None,
    session_id: Optional[str] = None,
    space_id: Optional[str] = None,
    **kwargs
) -> List[Dict[str, Any]]:
    if not db:
        return [{"message": "Knowledge base search requires active database session."}]

    try:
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
            # Unscoped query: match only global standalone documents (not scoped to a Space or specific session)
            scope_clauses.append(Document.space_id.is_(None) & Document.session_id.is_(None))

        base_filter = or_(*scope_clauses)
        if user_id:
            try:
                base_filter = base_filter & (Document.user_id == uuid.UUID(str(user_id)))
            except ValueError:
                pass

        if document_name and document_name.strip():
            base_filter = base_filter & Document.filename.ilike(f"%{document_name.strip()}%")

        clean_q = (query or "").strip()
        query_vector = await get_embedding(clean_q)

        vec_rows: List[Dict[str, Any]] = []
        fts_rows: List[Dict[str, Any]] = []

        # 1. Semantic Vector Search
        if query_vector is not None:
            try:
                await db.execute(text("SET LOCAL hnsw.iterative_scan = relaxed_order;"))
            except Exception:
                pass

            dist_expr = DocumentChunk.embedding.cosine_distance(query_vector)
            vec_stmt = (
                select(
                    DocumentChunk.id,
                    DocumentChunk.chunk_text,
                    DocumentChunk.page_number,
                    Document.filename,
                    dist_expr.label("distance"),
                )
                .join(Document, DocumentChunk.document_id == Document.id)
                .where(
                    base_filter
                    & (DocumentChunk.embedding.isnot(None))
                    & (dist_expr <= MAX_SEMANTIC_DISTANCE)
                )
                .order_by(dist_expr.asc())
                .limit(top_k * 2)
            )
            try:
                for row in (await db.execute(vec_stmt)).fetchall():
                    vec_rows.append({
                        "id": str(row.id),
                        "document": row.filename,
                        "page": row.page_number,
                        "content": row.chunk_text,
                        "score": round(max(0.0, 1.0 - float(row.distance)), 4)
                    })
            except Exception:
                pass

        # 2. Full-Text Search (TSVECTOR GIN + ILIKE fallback for symbols)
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
                        Document.filename,
                        func.ts_rank_cd(
                            DocumentChunk.search_vector,
                            doc_tsquery,
                            32
                        ).label("fts_rank")
                    )
                    .join(Document, DocumentChunk.document_id == Document.id)
                    .where(
                        base_filter &
                        (DocumentChunk.search_vector.op("@@")(doc_tsquery))
                    )
                    .order_by(text("fts_rank DESC"))
                    .limit(top_k * 2)
                )
                for row in (await db.execute(fts_stmt)).fetchall():
                    fts_rows.append({
                        "id": str(row.id),
                        "document": row.filename,
                        "page": row.page_number,
                        "content": row.chunk_text,
                        "score": 1.0
                    })
            except Exception:
                pass

        # ILIKE fallback if keyword terms didn't match via tsquery
        if not fts_rows and clean_q:
            kw_terms = _extract_keyword_terms(clean_q)
            kw_clauses = [DocumentChunk.chunk_text.ilike(f"%{clean_q}%")]
            for term in kw_terms:
                escaped = term.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
                kw_clauses.append(DocumentChunk.chunk_text.ilike(f"%{escaped}%"))

            kw_stmt = (
                select(
                    DocumentChunk.id,
                    DocumentChunk.chunk_text,
                    DocumentChunk.page_number,
                    Document.filename,
                )
                .join(Document, DocumentChunk.document_id == Document.id)
                .where(base_filter & or_(*kw_clauses))
                .limit(top_k * 2)
            )
            try:
                for row in (await db.execute(kw_stmt)).fetchall():
                    fts_rows.append({
                        "id": str(row.id),
                        "document": row.filename,
                        "page": row.page_number,
                        "content": row.chunk_text,
                        "score": 0.8
                    })
            except Exception:
                pass

        # Fuse via RRF
        is_sym = is_symbol_heavy_query(clean_q)
        w_fts = 1.5 if is_sym else 0.9
        w_vec = 0.8 if is_sym else 1.3

        fused = rrf_merge(
            vec_items=vec_rows,
            fts_items=fts_rows,
            key_fn=lambda x: f"{x['document']}:{x['page']}:{(x['content'] or '')[:60]}",
            w_vec=w_vec,
            w_fts=w_fts,
            top_k=top_k
        )

        merged = []
        for item in fused:
            r = item["vec_item"] or item["fts_item"]
            merged.append({
                "document": r["document"],
                "page": r["page"],
                "content": r["content"][:700] + ("..." if len(r["content"]) > 700 else ""),
                "score": r.get("score", 1.0)
            })

        if not merged:
            return [{"message": f"No relevant content found matching '{query}' in this Space or session's documents."}]

        return merged[:top_k]
    except Exception as e:
        return [{"error": f"Document search error: {str(e)}"}]
