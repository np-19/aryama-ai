"""Web URL fetching and docs-prefix crawling for Space Sources."""
import hashlib
import html as html_lib
import re
from typing import Callable, Dict, List, Optional
from urllib.parse import urljoin, urlsplit, urlunsplit
import httpx

from app.services.github_url import fetch_github_url_async, parse_github_url
from app.tools.web_search import _validate_public_url

_SKIP_CRAWL_EXT_RE = re.compile(
    r"\.(?:png|jpe?g|gif|webp|svg|ico|pdf|zip|tar|gz|mp3|mp4|wav|woff2?|ttf|eot|css|js|mjs|map)$",
    re.IGNORECASE,
)
MAX_CRAWL_PAGES = 15
REQUEST_TIMEOUT_S = 10.0


def _extract_title_from_html(raw_html: str) -> str:
    m = re.search(r"<title[^>]*>([\s\S]*?)</title>", raw_html, re.IGNORECASE)
    if not m:
        return ""
    text = re.sub(r"<[^>]+>", "", m.group(1))
    return re.sub(r"\s+", " ", html_lib.unescape(text)).strip()


def _extract_html_text(raw_html: str) -> str:
    try:
        import trafilatura
        extracted = trafilatura.extract(raw_html, include_comments=False, include_tables=True)
        if extracted and extracted.strip():
            return extracted.strip()
    except Exception:
        pass
    stripped = re.sub(r"<(script|style|noscript)[^>]*>[\s\S]*?</\1>", " ", raw_html, flags=re.IGNORECASE)
    stripped = re.sub(r"<[^>]+>", " ", stripped)
    return re.sub(r"\s+", " ", html_lib.unescape(stripped)).strip()


def _extract_links_from_html(raw_html: str, base_url: str) -> List[str]:
    links: List[str] = []
    seen = set()
    for m in re.finditer(r"<a\b[^>]*\bhref\s*=\s*(?:\"([^\"]*)\"|'([^']*)')", raw_html, re.IGNORECASE):
        raw = (m.group(1) or m.group(2) or "").strip()
        if not raw or raw.startswith(("#", "mailto:", "javascript:")):
            continue
        try:
            resolved = urljoin(base_url, raw)
            parsed = urlsplit(resolved)
            if parsed.scheme not in ("http", "https"):
                continue
            clean = urlunsplit((parsed.scheme, parsed.netloc, parsed.path, parsed.query, ""))
            if clean not in seen:
                seen.add(clean)
                links.append(clean)
        except Exception:
            continue
    return links


def _normalized_prefix_dir(raw_url: str) -> tuple[str, str]:
    parsed = urlsplit(raw_url)
    origin = f"{parsed.scheme}://{parsed.netloc}"
    path = parsed.path or "/"
    if not path.endswith("/"):
        last_slash = path.rfind("/")
        path = path[: last_slash + 1] if last_slash >= 0 else "/"
    return origin, path


def _canonical_crawl_key(raw_url: str) -> str:
    parsed = urlsplit(raw_url)
    path = parsed.path.rstrip("/") if len(parsed.path) > 1 else parsed.path
    return urlunsplit((parsed.scheme, parsed.netloc, path, parsed.query, ""))


async def fetch_web_document(
    raw_url: str,
    *,
    validate_url: Callable[[str], str] = _validate_public_url,
    client: Optional[httpx.AsyncClient] = None,
) -> Dict[str, object]:
    current_url = validate_url(raw_url)
    if parse_github_url(current_url):
        gh = await fetch_github_url_async(current_url, client=client)
        if gh is not None:
            if gh.get("error"):
                raise RuntimeError(str(gh["error"]))
            return {
                "url": str(gh.get("url") or current_url),
                "title": str(gh.get("title") or current_url),
                "text": str(gh.get("content") or ""),
                "links": [],
            }
    owns_client = client is None
    http_client = client or httpx.AsyncClient(timeout=REQUEST_TIMEOUT_S, follow_redirects=False, trust_env=False)
    res: Optional[httpx.Response] = None
    try:
        for _ in range(4):
            validate_url(current_url)
            res = await http_client.get(
                current_url,
                headers={
                    "User-Agent": "Aryama-AI-SourceIndexer/1.0",
                    "Accept": "text/html,text/plain,text/markdown;q=0.9,*/*;q=0.5",
                },
            )
            if res.status_code in (301, 302, 303, 307, 308):
                loc = res.headers.get("location")
                if loc:
                    current_url = urljoin(current_url, loc)
                    continue
            break
    finally:
        if owns_client:
            await http_client.aclose()

    if res is None or res.status_code >= 400:
        raise RuntimeError(f"Failed to fetch URL ({res.status_code if res else 'unknown'}).")

    content_type = (res.headers.get("content-type") or "").lower()
    body = res.text
    parsed = urlsplit(current_url)
    if "text/plain" in content_type or "text/markdown" in content_type:
        seg = [s for s in parsed.path.split("/") if s]
        title = seg[-1] if seg else (parsed.hostname or current_url)
        return {"url": current_url, "title": title, "text": body.strip(), "links": []}

    title = _extract_title_from_html(body) or parsed.hostname or current_url
    text = _extract_html_text(body)
    links = _extract_links_from_html(body, current_url)
    return {"url": current_url, "title": title, "text": text, "links": links}


async def crawl_url_source(
    start_url: str,
    *,
    mode: str = "page",
    max_pages: int = MAX_CRAWL_PAGES,
    validate_url: Callable[[str], str] = _validate_public_url,
    client: Optional[httpx.AsyncClient] = None,
) -> List[Dict[str, str]]:
    crawl_mode = "docs_prefix" if mode == "docs_prefix" else "page"
    limit = 1 if crawl_mode == "page" else min(MAX_CRAWL_PAGES, max(1, int(max_pages)))
    validated_start = validate_url(start_url)
    origin, prefix = _normalized_prefix_dir(validated_start)

    visited: set[str] = set()
    queue: List[str] = [validated_start]
    pages: List[Dict[str, str]] = []

    while queue and len(pages) < limit:
        next_url = queue.pop(0)
        key = _canonical_crawl_key(next_url)
        if key in visited:
            continue
        visited.add(key)

        try:
            doc = await fetch_web_document(next_url, validate_url=validate_url, client=client)
            text = str(doc.get("text") or "").strip()
            if text:
                pages.append({
                    "url": str(doc["url"]),
                    "title": str(doc["title"]),
                    "text": text,
                    "content_hash": hashlib.sha256(text.encode("utf-8")).hexdigest(),
                })
            if crawl_mode == "docs_prefix":
                for link in doc.get("links", []):  # type: ignore[attr-defined]
                    try:
                        u = urlsplit(str(link))
                        link_origin = f"{u.scheme}://{u.netloc}"
                        if link_origin != origin:
                            continue
                        if not u.path.startswith(prefix):
                            continue
                        if _SKIP_CRAWL_EXT_RE.search(u.path):
                            continue
                        link_key = _canonical_crawl_key(str(link))
                        if link_key not in visited:
                            queue.append(str(link))
                    except Exception:
                        continue
        except Exception:
            if not pages and crawl_mode == "page":
                raise

    return pages
