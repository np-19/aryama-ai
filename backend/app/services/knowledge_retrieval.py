"""Plan a scoped knowledge search and format evidence for the model."""
import asyncio
from dataclasses import dataclass, field
from itertools import zip_longest
import json
import re
import time
from typing import Any, Dict, List, Literal, Optional, TypedDict

from app.core.config import settings
from app.core.gemini_helper import generate_with_gemini_fallback
from app.db.database import AsyncSessionLocal


class RetrievalPlan(TypedDict):
    mode: Literal["full_context", "read_pages", "overview", "search"]
    queries: list[str]
    document_name: str | None
    page_start: int | None
    page_end: int | None


def _hits(rows):
    return [r for r in rows or [] if isinstance(r, dict) and r.get("document") and r.get("content")]


def _append_unique(rows, candidates, limit):
    def key(hit):
        return hit.get("document"), hit.get("page"), (hit.get("content") or "")[:80]

    seen = {key(row) for row in rows if isinstance(row, dict)}
    for hit in candidates:
        if len(rows) >= limit:
            break
        if hit is not None and key(hit) not in seen:
            seen.add(key(hit))
            rows.append(hit)
    return rows


@dataclass
class KnowledgeRetrieval:
    session_id: str
    user_id: str
    space_id: str | None
    passages: str = field(default="", init=False)

    _SMALL_CORPUS_MAX_CHARS = 14_000
    _OVERVIEW_INTENT_RE = re.compile(
        r"\b(summar(?:ize|y)|overview|key takeaways|main points|highlights|outline|"
        r"what(?:'s| is| are) in|all (?:the )?(?:files|sources|docs|documents)|"
        r"entire (?:file|doc|document|space)|quiz me|flashcards?|study guide|draft an update)\b",
        re.IGNORECASE,
    )
    _PAGE_RANGE_RE = re.compile(r"\b(?:pages?|pp?\.?)\s*(\d{1,4})(?:\s*[-–to]+\s*(\d{1,4}))?\b", re.IGNORECASE)

    @staticmethod
    def is_trivial_chitchat(prompt: str) -> bool:
        clean = (prompt or "").strip().lower().rstrip("!.?,")
        return clean in {
            "hi", "hello", "hey", "yo", "sup", "thanks", "thank you", "thx",
            "ok", "okay", "cool", "got it", "bye", "goodbye", "good morning",
            "good afternoon", "good evening", "good night",
        }

    @staticmethod
    def _detect_referenced_source(prompt: str, scope_ctx: Dict[str, Any]) -> Optional[str]:
        low = (prompt or "").lower()
        candidates: List[str] = []
        for src in scope_ctx.get("space_sources") or []:
            if src.get("title"):
                candidates.append(str(src["title"]))
            for fname in src.get("filenames") or []:
                candidates.append(str(fname))
        for fname in (scope_ctx.get("space_files") or []) + (scope_ctx.get("session_files") or []):
            candidates.append(str(fname))

        best: Optional[str] = None
        for cand in candidates:
            c = cand.strip()
            if len(c) < 3:
                continue
            c_low = c.lower()
            stem = c_low.rsplit(".", 1)[0] if "." in c_low else c_low
            if c_low in low or (len(stem) >= 4 and re.search(rf"\b{re.escape(stem)}\b", low)):
                if best is None or len(c) > len(best):
                    best = cand
        return best

    @classmethod
    def _detect_page_range(cls, prompt: str) -> tuple[Optional[int], Optional[int]]:
        m = cls._PAGE_RANGE_RE.search(prompt or "")
        if not m:
            return None, None
        start = max(1, int(m.group(1)))
        end = max(start, int(m.group(2))) if m.group(2) else start
        return start, min(end, start + 10)

    @staticmethod
    def _clean_domain_query(prompt: str, chat_history: Optional[List[Dict[str, Any]]]) -> str:
        from app.tools.file_search import _extract_keyword_terms

        clean = (prompt or "").strip()
        terms = _extract_keyword_terms(clean, max_terms=10)
        words = clean.lower().split()
        pronoun_refs = {"it", "they", "their", "them", "this", "that", "these", "those", "above", "same"}
        needs_history = len(terms) <= 2 or any(w.strip(".,?!:;()") in pronoun_refs for w in words)

        if chat_history and needs_history:
            hist_terms: List[str] = []
            seen = {t.lower() for t in terms}
            for msg in reversed(chat_history[-6:]):
                content = msg.get("content") or ""
                if "<AttachedDocument" in content:
                    content = re.sub(r"<AttachedDocument[^>]*>[\s\S]*?</AttachedDocument>", " ", content)
                for t in _extract_keyword_terms(content[:400], max_terms=6):
                    if t.lower() not in seen:
                        seen.add(t.lower())
                        hist_terms.append(t)
                if len(hist_terms) >= 6:
                    break
            terms = (terms + hist_terms)[:10]

        return " ".join(terms) if terms else clean[:200]

    @staticmethod
    async def _rewrite_kb_queries(
        user_prompt: str,
        scope_ctx: Dict[str, Any],
        chat_history: Optional[List[Dict[str, Any]]],
    ) -> Optional[Dict[str, Any]]:
        if not (settings.GEMINI_API_KEY or "").strip():
            return None
        manifest_lines = []
        for s in (scope_ctx.get("space_sources") or [])[:12]:
            preview = f" — {s['preview']}" if s.get("preview") else ""
            manifest_lines.append(f"- {s['title']} ({s['kind']}, {s['status']}){preview}")
        for d in (scope_ctx.get("session_docs_meta") or [])[:6]:
            preview = f" — {d['preview']}" if d.get("preview") else ""
            manifest_lines.append(f"- {d['filename']} (session file){preview}")

        recent_lines = []
        for msg in (chat_history or [])[-4:]:
            role = "User" if msg.get("role") == "user" else "Assistant"
            txt = (msg.get("content") or "").strip()[:200]
            if txt:
                recent_lines.append(f"{role}: {txt}")

        rewrite_prompt = (
            f"Space: {scope_ctx.get('space_name') or 'Session'}\n"
            f"Sources:\n" + ("\n".join(manifest_lines) or "- None") + "\n\n"
            + ("Recent chat:\n" + "\n".join(recent_lines) + "\n\n" if recent_lines else "")
            + f"User message: {user_prompt[:800]}"
        )
        system_msg = (
            "You convert a user message into knowledge-base retrieval queries. "
            "Return STRICT JSON only: "
            '{"intent":"search"|"overview"|"read_doc","queries":["q1","q2"],"document_name":null|"title"}. '
            "Rules: strip conversational filler ('based on uploaded files', 'explain', 'please'); "
            "write 1 to 3 concise keyword/concept queries suitable for hybrid semantic+FTS search; "
            "use intent='overview' for broad summary/quiz/outline requests across sources; "
            "use intent='read_doc' only when the user asks to read/summarize a specific named document."
        )
        try:
            raw = await asyncio.wait_for(
                generate_with_gemini_fallback(
                    contents=rewrite_prompt,
                    system_instruction=system_msg,
                    temperature=0.0,
                    response_mime_type="application/json",
                ),
                timeout=1.8,
            )
            if not raw:
                return None
            parsed = json.loads(raw)
            if not isinstance(parsed, dict):
                return None
            intent = parsed.get("intent")
            if intent not in ("search", "overview", "read_doc"):
                intent = "search"
            queries = [
                str(q).strip()[:160]
                for q in (parsed.get("queries") or [])
                if isinstance(q, str) and q.strip()
            ][:3]
            doc_name = parsed.get("document_name")
            if not isinstance(doc_name, str) or not doc_name.strip():
                doc_name = None
            return {"intent": intent, "queries": queries, "document_name": doc_name}
        except Exception:
            return None

    async def plan(
        self,
        user_prompt: str,
        chat_history: Optional[List[Dict[str, Any]]],
        scope_ctx: Dict[str, Any],
    ) -> RetrievalPlan:
        from app.tools.file_search import _extract_keyword_terms

        total_chars = int(scope_ctx.get("total_ready_chars") or 0)
        total_chunks = int(scope_ctx.get("total_ready_chunks") or 0)
        if 0 < total_chars <= self._SMALL_CORPUS_MAX_CHARS and total_chunks > 0:
            return {"mode": "full_context", "queries": [], "document_name": None, "page_start": None, "page_end": None}

        doc_name = self._detect_referenced_source(user_prompt, scope_ctx)
        page_start, page_end = self._detect_page_range(user_prompt)
        if page_start is not None:
            return {
                "mode": "read_pages",
                "queries": [],
                "document_name": doc_name,
                "page_start": page_start,
                "page_end": page_end,
            }

        domain_terms = _extract_keyword_terms(user_prompt, max_terms=10)
        cleaned_query = self._clean_domain_query(user_prompt, chat_history)
        if self._OVERVIEW_INTENT_RE.search(user_prompt or "") or len(domain_terms) <= 1:
            return {
                "mode": "overview",
                "queries": [cleaned_query] if len(domain_terms) >= 1 and cleaned_query else [],
                "document_name": doc_name,
                "page_start": None,
                "page_end": None,
            }

        words = (user_prompt or "").split()
        pronoun_refs = {"it", "they", "their", "them", "this", "that", "these", "those", "above", "same"}
        should_rewrite = (
            total_chars > self._SMALL_CORPUS_MAX_CHARS
            and (len(words) >= 5 or any(w.strip(".,?!:;()").lower() in pronoun_refs for w in words))
        )
        if should_rewrite:
            rewritten = await self._rewrite_kb_queries(user_prompt, scope_ctx, chat_history)
            if rewritten:
                if rewritten["intent"] == "overview":
                    return {
                        "mode": "overview",
                        "queries": rewritten["queries"][:1] or ([cleaned_query] if cleaned_query else []),
                        "document_name": rewritten["document_name"] or doc_name,
                        "page_start": None,
                        "page_end": None,
                    }
                if rewritten["intent"] == "read_doc" and (rewritten["document_name"] or doc_name):
                    return {
                        "mode": "overview",
                        "queries": rewritten["queries"][:1],
                        "document_name": rewritten["document_name"] or doc_name,
                        "page_start": None,
                        "page_end": None,
                    }
                if rewritten["queries"]:
                    return {
                        "mode": "search",
                        "queries": rewritten["queries"],
                        "document_name": rewritten["document_name"] or doc_name,
                        "page_start": None,
                        "page_end": None,
                    }

        return {
            "mode": "search",
            "queries": [cleaned_query or (user_prompt or "").strip()[:200]],
            "document_name": doc_name,
            "page_start": None,
            "page_end": None,
        }

    async def _retrieve(self, db, plan: RetrievalPlan, user_prompt: str, limit: int) -> list[dict]:
        from app.tools.file_search import load_scoped_chunks, sample_overview_chunks, search_knowledge_base

        scope = dict(db=db, user_id=self.user_id, session_id=self.session_id, space_id=self.space_id)
        document = plan["document_name"]
        queries = plan["queries"]
        if plan["mode"] == "full_context":
            return await load_scoped_chunks(**scope, max_chunks=24, max_total_chars=self._SMALL_CORPUS_MAX_CHARS)
        if plan["mode"] == "read_pages":
            return await load_scoped_chunks(
                **scope, document_name=document, page_start=plan["page_start"],
                page_end=plan["page_end"], max_chunks=limit,
            )
        if plan["mode"] == "overview":
            if document:
                rows = await load_scoped_chunks(**scope, document_name=document, max_chunks=limit)
            else:
                rows = await sample_overview_chunks(**scope, max_chunks=limit)
            if queries and len(rows) < limit:
                extra = await search_knowledge_base(**scope, query=queries[0], top_k=limit, document_name=document)
                _append_unique(rows, _hits(extra), limit)
            return rows

        # These searches share one database session. Interleave their rankings
        # so a high-volume query cannot crowd out the other interpretations.
        rankings = []
        queries = queries or [user_prompt.strip()]
        for query in queries[:3]:
            hits = _hits(await search_knowledge_base(**scope, query=query, top_k=limit, document_name=document))
            if not hits and document:
                hits = _hits(await search_knowledge_base(**scope, query=query, top_k=limit))
            if hits:
                rankings.append(hits)
        if not rankings:
            return [{"message": f"No direct hits for {queries}."}]
        if len(rankings) == 1:
            return rankings[0][:limit]
        interleaved = (hit for rank in zip_longest(*rankings) for hit in rank)
        return _append_unique([], interleaved, limit)

    async def prefetch(self, user_prompt, chat_history, scope_ctx, strict_kb_only, *, tool_log: list[dict]):
        plan = await self.plan(user_prompt, chat_history, scope_ctx)
        prefetch_top_k = 8 if strict_kb_only else 6
        prefetch_args: Dict[str, Any] = {
            "query": ", ".join(plan["queries"]) if plan["queries"] else plan["mode"],
            "top_k": prefetch_top_k,
            "mode": plan["mode"],
        }
        if plan.get("document_name"):
            prefetch_args["document_name"] = plan["document_name"]
        yield {'type': 'tool_start', 'tool': 'search_knowledge_base', 'args': prefetch_args}
        prefetch_start = time.perf_counter()
        try:
            async with AsyncSessionLocal() as prefetch_db:
                prefetch_res = await self._retrieve(prefetch_db, plan, user_prompt, prefetch_top_k)
        except Exception as pf_err:
            prefetch_res = [{"error": f"Pre-retrieval failed: {str(pf_err)}"}]

        prefetch_ms = round((time.perf_counter() - prefetch_start) * 1000, 1)
        prefetch_has_error = any(isinstance(r, dict) and r.get("error") for r in (prefetch_res or []))
        tool_log.append({
            "name": "search_knowledge_base",
            "tool": "search_knowledge_base",
            "engine": None,
            "args": prefetch_args,
            "result": prefetch_res,
            "duration_ms": prefetch_ms,
            "status": "error" if prefetch_has_error else "success",
        })
        yield {'type': 'tool_end', 'tool': 'search_knowledge_base', 'engine': None, 'result': prefetch_res, 'duration_ms': prefetch_ms, 'error': prefetch_has_error}

        self.passages = _format_passages(_hits(prefetch_res), scope_ctx, plan["queries"] or [user_prompt])


def _format_passages(valid_hits: list[dict], scope_ctx: dict, queries: list[str]) -> str:
    if valid_hits:
        hit_blocks = []
        for h in valid_hits:
            sk = h.get("source_kind")
            if sk == "github_file":
                line_range = (
                    f"#L{h['start_line']}-L{h['end_line']}"
                    if h.get("start_line") and h.get("end_line") else ""
                )
                header = f"[GitHub: {h.get('path') or h['document']}{line_range}]({h.get('url') or ''})"
            elif sk in ("github_issue", "github_pr"):
                header = f"[GitHub: {h['document']}]({h.get('url') or ''})"
            elif sk == "url":
                header = f"[Source: {h['document']}]({h.get('url') or ''})"
            elif sk == "note":
                header = f"[Note: {h['document']}]"
            else:
                ocr_tag = " (OCR)" if h.get("ocr_used") else ""
                header = f"[Document: {h['document']}, Page: {h.get('page', 1)}{ocr_tag}]"
            hit_blocks.append(f"{header}\n{h['content']}")
        formatted_hits = "\n\n".join(hit_blocks)
        return (
            "\n<PreRetrievedKnowledgeBasePassages>\n"
            f"{formatted_hits}\n"
            "</PreRetrievedKnowledgeBasePassages>\n"
        )
    else:
        pending_sources = scope_ctx.get("pending_sources") or []
        total_ready = int(scope_ctx.get("total_ready_chunks") or 0)
        if pending_sources and total_ready == 0:
            pending_names = ", ".join(title for title, _ in pending_sources)
            return (
                "\n<PreRetrievedKnowledgeBasePassages>\n"
                f"Attached Space sources ({pending_names}) are still indexing (queued/syncing), "
                "so no searchable chunks are ready yet. Inform the user that indexing is still in progress.\n"
                "</PreRetrievedKnowledgeBasePassages>\n"
            )
        else:
            return (
                "\n<PreRetrievedKnowledgeBasePassages>\n"
                f"Automatic pre-retrieval for {queries} returned no direct hits, "
                "but this Space has indexed sources listed in <SpaceContext>. Call 'search_knowledge_base' "
                "with different keywords or 'read_space_source' to inspect the relevant source before "
                "concluding information is missing.\n"
                "</PreRetrievedKnowledgeBasePassages>\n"
            )
