import re
import uuid
from typing import List, Dict, Any, Optional
from sqlalchemy import or_, func

from app.db.models import Document, SpaceSource
from app.services.hybrid_search import escape_like, is_symbol_heavy_query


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
