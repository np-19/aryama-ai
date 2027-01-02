"""Web URL fetching and docs-prefix crawling for Space Sources."""
import asyncio
from collections import deque
from contextlib import nullcontext
import hashlib
import html as html_lib
import re
from typing import Callable, Dict, Iterator, List, Optional
from urllib.parse import urljoin, urlsplit, urlunsplit
import httpx

from app.services.github_url import fetch_github_url_async, parse_github_url

_SKIP_CRAWL_EXT_RE = re.compile(
    r"\.(?:png|jpe?g|gif|webp|svg|ico|pdf|zip|tar|gz|mp3|mp4|wav|woff2?|ttf|eot|css|js|mjs|map)$",
    re.IGNORECASE,
)
MAX_CRAWL_PAGES = 15
REQUEST_TIMEOUT_S = 10.0
MAX_BODY_BYTES = 2 * 1024 * 1024
MAX_REQUESTS = 30
CRAWL_SECONDS = 45


class MissingPage(RuntimeError):
    pass


class CrawlResult(list):
    """Retain the list interface used by page consumers."""
    def __init__(self):
        super().__init__()
        self.missing = set()
        self.failed = set()
        self.truncated = False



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


def _iter_links_from_html(raw_html: str, base_url: str) -> Iterator[str]:
    # The caller filters scope and deduplicates before spending frontier slots.
    for m in re.finditer(r"<a\b[^>]*\bhref\s*=\s*(?:\"([^\"]*)\"|'([^']*)')", raw_html, re.IGNORECASE):
        raw = (m.group(1) or m.group(2) or "").strip()
        if not raw or raw.startswith(("#", "mailto:", "javascript:")):
            continue
        try:
            resolved = urljoin(base_url, raw)
            parsed = urlsplit(resolved)
            if parsed.scheme not in ("http", "https"):
                continue
            yield urlunsplit((parsed.scheme, parsed.netloc, parsed.path, parsed.query, ""))
        except ValueError:
            continue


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


def _validate_public_url(url: str) -> str:
    """Reject non-HTTP(S) schemes and private/loopback/link-local destinations (SSRF guard)."""
    import ipaddress
    import socket

    clean = (url or "").strip()
    parsed = urlsplit(clean)
    if parsed.scheme not in {"http", "https"} or not parsed.hostname or parsed.username is not None:
        raise ValueError("Only public http:// and https:// URLs are allowed.")
    host = parsed.hostname
    port = parsed.port or (443 if parsed.scheme == "https" else 80)
    try:
        infos = socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)
    except OSError:
        raise ValueError("Could not resolve target host.") from None
    ips = [ipaddress.ip_address(info[4][0]) for info in infos]
    if not ips or any(
        not (
            ip.is_global
            and not ip.is_multicast
            and not ip.is_reserved
            and not getattr(ip, "ipv4_mapped", None)
        )
        for ip in ips
    ):
        raise ValueError("Fetching private or internal network addresses is not allowed.")
    return clean


async def download_page(
    raw_url: str, validate_url: Callable[[str], str], client: Optional[httpx.AsyncClient] = None,
) -> tuple[str, str, str]:
    """Follow public HTTP redirects and bound the decoded response before extraction."""
    current_url = raw_url
    owns_client = client is None
    http_client = client or httpx.AsyncClient(timeout=REQUEST_TIMEOUT_S, follow_redirects=False, trust_env=False)

    try:
        for _ in range(4):
            await asyncio.to_thread(validate_url, current_url)
            async with http_client.stream("GET", current_url, follow_redirects=False, headers={
                "User-Agent": "Aryama-AI-SourceIndexer/1.0",
                "Accept": "text/html,text/plain,text/markdown;q=0.9,*/*;q=0.5",
                "Accept-Encoding": "identity",
            }) as res:
                if res.is_redirect and res.headers.get("location"):
                    current_url = urljoin(current_url, res.headers["location"])
                    continue
                if res.status_code in (404, 410) and current_url == raw_url:
                    raise MissingPage(f"Page missing ({res.status_code})")
                if res.status_code != 200:
                    raise RuntimeError(f"Failed to fetch URL ({res.status_code}).")
                data = bytearray()
                async for chunk in res.aiter_bytes(65536):
                    if len(data) + len(chunk) > MAX_BODY_BYTES:
                        raise ValueError("Page exceeds decoded size limit")
                    data.extend(chunk)
                body = data.decode(res.encoding or "utf-8", errors="replace")
                content_type = res.headers.get("content-type", "").lower()
                return current_url, body, content_type
        raise RuntimeError("Too many redirects")
    finally:
        if owns_client:
            await http_client.aclose()


async def fetch_web_document(
    raw_url: str,
    *,
    validate_url: Callable[[str], str] = _validate_public_url,
    client: Optional[httpx.AsyncClient] = None,
) -> Dict[str, object]:
    current_url = await asyncio.to_thread(validate_url, raw_url)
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
    current_url, body, content_type = await download_page(current_url, validate_url, client)
    parsed = urlsplit(current_url)
    if "text/plain" in content_type or "text/markdown" in content_type:
        seg = [s for s in parsed.path.split("/") if s]
        title = seg[-1] if seg else (parsed.hostname or current_url)
        return {"url": current_url, "title": title, "text": body.strip(), "links": []}

    title = _extract_title_from_html(body) or parsed.hostname or current_url
    text = _extract_html_text(body)
    links = _iter_links_from_html(body, current_url)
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

    visited = {_canonical_crawl_key(validated_start)}
    queue = deque([validated_start])
    pages = CrawlResult()
    manager = nullcontext(client) if client is not None else httpx.AsyncClient(
        timeout=REQUEST_TIMEOUT_S, follow_redirects=False, trust_env=False,
    )
    async with manager as shared:
        deadline = asyncio.get_running_loop().time() + CRAWL_SECONDS
        while queue and len(pages) < limit:
            remaining = deadline - asyncio.get_running_loop().time()
            if remaining <= 0:
                break
            url = queue.popleft()
            try:
                async with asyncio.timeout(remaining):
                    doc = await fetch_web_document(url, validate_url=validate_url, client=shared)
                text = str(doc.get("text") or "").strip()
                if not text:
                    raise ValueError("No readable text")
            except MissingPage:
                if url == validated_start:
                    raise
                pages.missing.add(url)
                continue
            except Exception:
                if url == validated_start:
                    raise
                pages.failed.add(url)
                continue

            pages.append({
                "url": str(doc["url"]), "title": str(doc["title"]), "text": text,
                "content_hash": hashlib.sha256(text.encode()).hexdigest(),
            })
            if crawl_mode == "docs_prefix":
                for link in doc.get("links", []):
                    if asyncio.get_running_loop().time() >= deadline:
                        pages.truncated = True
                        break
                    u = urlsplit(link)
                    if (f"{u.scheme}://{u.netloc}" != origin or not u.path.startswith(prefix)
                            or _SKIP_CRAWL_EXT_RE.search(u.path)):
                        continue
                    key = _canonical_crawl_key(link)
                    if key in visited:
                        continue
                    if len(visited) >= MAX_REQUESTS:
                        pages.truncated = True
                        break
                    visited.add(key)
                    queue.append(link)
    pages.truncated |= bool(queue)
    return pages
