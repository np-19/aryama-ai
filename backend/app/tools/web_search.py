import asyncio
import re
from typing import Optional, List, Dict, Any
from urllib.parse import urlsplit
from pydantic import BaseModel, Field
import httpx
import trafilatura

from app.core.config import settings
from app.orchestrator.registry import tool_registry
from app.services.github_url import fetch_github_url_async, fetch_github_profile
from app.services.url_fetch import _extract_title_from_html, _validate_public_url, download_page

SEARCH_RESULT_TEXT_LIMIT = 320
PAGE_CONTENT_LIMIT = 4000
DEFAULT_SEARCH_RESULTS = 5
WEB_REQUEST_TIMEOUT_SECONDS = 4
DETAILED_SEARCH_TIMEOUT_SECONDS = 8
SEARCH_UNAVAILABLE = "search_unavailable"

_EXPLICIT_LOOKUP = re.compile(r"^(?:please\s+)?(?:search (?:the web|online) for|web search for|find online)\s+(.+)$", re.I)
_SCORE_LOOKUP = re.compile(
    r"(?:(?:what(?:'s| is) (?:the )?)?(?:current |latest |live |today's )?"
    r"(?:cricket|football|soccer|basketball|tennis) (?:live )?scores?(?: today| now)?)",
    re.I,
)
_WEATHER_LOOKUP = re.compile(r"(?:what(?:'s| is) the )?(?:current )?weather (?:in|for) .+", re.I)
_CURRENT_FACT_LOOKUP = re.compile(
    r"(?:what(?:'s| is) the )?(?:current|latest) (?:(?:version|release|price) (?:of|for)|news (?:on|about)) .+",
    re.I,
)
_LOOKUP_EXCLUSIONS = re.compile(
    r"\b(?:my|our|this|same|previous|compare|analysis|analy[sz]e|explain|research|read|extract|summari[sz]e"
    r"|full (?:text|article|page)|chart|graph|table|report"
    r"|map|timeline|diagram|visuali[sz]e|itinerary|route|interactive|image|cards?"
    r"|offline|without|don't|do not|no web)\b",
    re.I,
)


def simple_web_query(prompt: str) -> Optional[str]:
    """Recognize short, self-contained public lookups without a classifier call."""
    if len(prompt) > 160 or any(char in prompt for char in "\r\n") or "://" in prompt or _LOOKUP_EXCLUSIONS.search(prompt):
        return None
    query = prompt.strip().rstrip("?.!")
    explicit = _EXPLICIT_LOOKUP.fullmatch(query)
    if explicit:
        return explicit[1].strip() or None
    if _SCORE_LOOKUP.fullmatch(query):
        return query if re.search(r"\b(?:live|today|now)\b", query, re.I) else f"{query} live today"
    if _WEATHER_LOOKUP.fullmatch(query) or _CURRENT_FACT_LOOKUP.fullmatch(query):
        return query
    return None


def web_request_key(name: str, args: Dict[str, Any]) -> Optional[tuple]:
    """Identify repeated requests within one turn."""
    if not isinstance(args, dict):
        return None
    if name == "search_web" and isinstance(args.get("query"), str):
        count = args.get("num_results", DEFAULT_SEARCH_RESULTS)
        include_page_content = args.get("include_page_content", False)
        if type(count) is int and type(include_page_content) is bool:
            return name, args["query"], count, include_page_content
    if name == "fetch_web_page" and isinstance(args.get("url"), str):
        return name, args["url"]
    return None


def search_results_for_model(results: List[Dict[str, str]]) -> List[Dict[str, str]]:
    """Clip provider prose while preserving URLs, titles and the saved results."""
    model_results = []
    for result in results:
        model_result = dict(result)
        for key in ("snippet", "direct_answer"):
            value = model_result.get(key)
            if isinstance(value, str) and len(value) > SEARCH_RESULT_TEXT_LIMIT:
                model_result[key] = value[:SEARCH_RESULT_TEXT_LIMIT].rstrip() + "…"
        model_results.append(model_result)
    return model_results


class WebSearchInput(BaseModel):
    query: str = Field(description="Search terms.")
    num_results: int = Field(default=DEFAULT_SEARCH_RESULTS, ge=1, le=8, description="Results to return.")
    include_page_content: bool = Field(
        default=False,
        description="Request extracted page text when the answer depends on details inside search results.",
    )

class PageFetchInput(BaseModel):
    url: str = Field(description="Full http(s) URL.")

def _search_serper(query: str, num_results: int) -> List[Dict[str, str]]:
    """Serper.dev: Google Search API returning knowledge graph, answer box, and organic results."""
    try:
        url = "https://google.serper.dev/search"
        headers = {
            "X-API-KEY": settings.SERPER_API_KEY,
            "Content-Type": "application/json"
        }
        payload = {
            "q": query,
            "num": num_results
        }
        with httpx.Client(timeout=WEB_REQUEST_TIMEOUT_SECONDS) as client:
            resp = client.post(url, headers=headers, json=payload)
            if resp.status_code != 200:
                return [{"error": f"Serper search returned status {resp.status_code}: {resp.text}"}]
            
            data = resp.json()
            results = []
            
            # 1. Answer Box / Direct Answer
            if data.get("answerBox"):
                ab = data["answerBox"]
                ans = ab.get("snippet") or ab.get("answer") or ab.get("title")
                if ans:
                    results.append({"direct_answer": ans, "engine": "serper/google"})
                    
            # 2. Knowledge Graph
            if data.get("knowledgeGraph"):
                kg = data["knowledgeGraph"]
                kg_title = kg.get("title", "")
                kg_desc = kg.get("description", "")
                if kg_title and kg_desc:
                    results.append({
                        "title": f"Knowledge Graph: {kg_title}",
                        "url": kg.get("descriptionSource", kg.get("website", "")),
                        "snippet": kg_desc,
                        "engine": "serper/google"
                    })
                    
            # 3. Organic Google Results
            for r in data.get("organic", []):
                results.append({
                    "title": r.get("title", ""),
                    "url": r.get("link", ""),
                    "snippet": r.get("snippet", ""),
                    "engine": "serper/google"
                })
                if len(results) >= num_results + 1:
                    break
                    
            return results if results else [{"message": "No results found for query."}]
    except Exception as e:
        return [{"error": f"Serper search failed: {str(e)}"}]

def _search_jina(query: str, num_results: int) -> List[Dict[str, str]]:
    """Jina AI Search: Neural agent search returning structured results with 10M token pool."""
    try:
        import urllib.parse
        encoded_query = urllib.parse.quote_plus(query)
        url = f"https://s.jina.ai/{encoded_query}"
        headers = {
            "Accept": "application/json"
        }
        if settings.JINA_API_KEY:
            headers["Authorization"] = f"Bearer {settings.JINA_API_KEY}"
            
        with httpx.Client(timeout=WEB_REQUEST_TIMEOUT_SECONDS) as client:
            resp = client.get(url, headers=headers)
            if resp.status_code != 200:
                return [{"error": f"Jina search returned status {resp.status_code}: {resp.text}"}]
            
            data = resp.json()
            items = data.get("data", [])
            if not items:
                return [{"message": "No results found for query."}]
                
            results = []
            for item in items[:num_results]:
                results.append({
                    "title": item.get("title", ""),
                    "url": item.get("url", ""),
                    "snippet": item.get("description") or (item.get("content", "")[:300] + "..."),
                    "engine": "jina"
                })
            return results if results else [{"message": "No results found for query."}]
    except Exception as e:
        return [{"error": f"Jina search failed: {str(e)}"}]

def _search_tavily(query: str, num_results: int, *, include_page_content: bool = False) -> List[Dict[str, str]]:
    """Search with optional extracted page text in the same request."""
    try:
        url = "https://api.tavily.com/search"
        headers = {"Authorization": f"Bearer {settings.TAVILY_API_KEY}"}
        payload = {
            "query": query,
            "search_depth": "basic",
            "include_answer": not include_page_content,
            "include_raw_content": include_page_content,
            "max_results": num_results
        }
        timeout = DETAILED_SEARCH_TIMEOUT_SECONDS if include_page_content else WEB_REQUEST_TIMEOUT_SECONDS
        with httpx.Client(timeout=timeout) as client:
            resp = client.post(url, headers=headers, json=payload)
            if resp.status_code != 200:
                return [{"error": f"Tavily search returned status {resp.status_code}."}]
            
            data = resp.json()
            results = []
            if data.get("answer"):
                results.append({"direct_answer": data["answer"], "engine": "tavily"})
                
            for r in data.get("results", []):
                result = {
                    "title": r.get("title", ""),
                    "url": r.get("url", ""),
                    "snippet": r.get("content", ""),
                    "engine": "tavily"
                }
                page_content = r.get("raw_content")
                if include_page_content and isinstance(page_content, str) and page_content.strip():
                    page_content = page_content.strip()
                    result["page_content"] = (
                        page_content[:PAGE_CONTENT_LIMIT].rstrip() + "…"
                        if len(page_content) > PAGE_CONTENT_LIMIT else page_content
                    )
                results.append(result)
            return results if results else [{"message": "No results found for query."}]
    except Exception as e:
        return [{"error": f"Tavily search failed: {str(e)}"}]

def _clean_ddg_url(raw_url: str) -> str:
    """Extracts direct destination URL from DuckDuckGo redirect link."""
    if "uddg=" in raw_url:
        import urllib.parse
        parsed = urllib.parse.parse_qs(urllib.parse.urlparse(raw_url).query)
        if "uddg" in parsed:
            return parsed["uddg"][0]
    return raw_url

def _search_ddg_fallback(query: str, num_results: int) -> List[Dict[str, str]]:
    """Fallback search using DuckDuckGo with robust HTML scraper."""
    # 1. Try DDGS package first
    try:
        from duckduckgo_search import DDGS
        with DDGS(timeout=WEB_REQUEST_TIMEOUT_SECONDS) as ddgs:
            raw = list(ddgs.text(query, max_results=num_results))
            if raw:
                return [
                    {
                        "title": r.get("title", ""),
                        "url": r.get("href", ""),
                        "snippet": r.get("body", ""),
                        "engine": "duckduckgo"
                    }
                    for r in raw
                ]
    except Exception:
        pass

    # 2. Resilient Fallback: DuckDuckGo HTML endpoint parsed via lxml
    try:
        url = "https://html.duckduckgo.com/html/"
        headers = {
            "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36",
            "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8"
        }
        with httpx.Client(timeout=WEB_REQUEST_TIMEOUT_SECONDS, follow_redirects=True) as client:
            resp = client.post(url, data={"q": query}, headers=headers)
            if resp.status_code == 200:
                from lxml import html as lxml_html
                tree = lxml_html.fromstring(resp.text)
                titles = tree.xpath('//a[@class="result__a"]')
                snippets = tree.xpath('//a[@class="result__snippet"]')
                
                results = []
                seen_urls = set()
                for t_el, s_el in zip(titles, snippets):
                    raw_href = t_el.get("href", "")
                    clean_u = _clean_ddg_url(raw_href)
                    t_text = t_el.text_content().strip()
                    s_text = s_el.text_content().strip()
                    if clean_u and clean_u.startswith("http") and clean_u not in seen_urls:
                        seen_urls.add(clean_u)
                        results.append({
                            "title": t_text,
                            "url": clean_u,
                            "snippet": s_text,
                            "engine": "duckduckgo"
                        })
                        if len(results) >= num_results:
                            break
                if results:
                    return results
                if "result--no-result" in resp.text:
                    return [{"message": "No results found for query."}]
    except Exception:
        pass

    return [{"error": "The free web search route is unavailable."}]

def _scoped_hits(query: str, results: List[Dict[str, str]]) -> List[Dict[str, str]]:
    """Enforce a single site: constraint even if a fallback provider ignores it."""
    sites = re.findall(r"(?:^|\s)site:(?:https?://)?([^\s]+)", query, re.I)
    if len(sites) != 1 or " OR " in query:
        return results
    domain, _, path = sites[0].lower().partition("/")
    if not re.fullmatch(r"[a-z0-9.-]+", domain):
        return results
    path = path.rstrip("/")
    matches = []
    for row in results:
        try:
            candidate = urlsplit(row.get("url") or "")
        except ValueError:
            continue
        host = candidate.hostname or ""
        if host != domain and not host.endswith("." + domain):
            continue
        target = candidate.path.lower().strip("/")
        if not path or target == path or target.startswith(path + "/"):
            matches.append(row)
    return matches


@tool_registry.register(
    name="search_web",
    workspace="staged",
    scope="web",
    description="Discover sources by topic. Search hits cannot verify an exact URL or redirect. Use fetch_web_page for links.",
    parameters_model=WebSearchInput,
    format_result=lambda rows: search_results_for_model(rows) if isinstance(rows, list) else rows,
    is_safe=True,
    # One Tavily attempt, Serper, Jina, and up to two DuckDuckGo attempts.
    timeout_seconds=DETAILED_SEARCH_TIMEOUT_SECONDS + 4 * WEB_REQUEST_TIMEOUT_SECONDS + 2
)
def search_web(
    query: str, num_results: int = DEFAULT_SEARCH_RESULTS, include_page_content: bool = False,
) -> List[Dict[str, str]]:
    """Prefer Serper for quick searches and Tavily for searches needing page text."""
    empty_result = False
    if include_page_content and settings.TAVILY_API_KEY:
        results = _search_tavily(query, num_results, include_page_content=True)
        hits = [row for row in _scoped_hits(query, results) if row.get("url")]
        if hits:
            return hits
        empty_result = not any(row.get("error") for row in results)

    routes = (
        (settings.SERPER_API_KEY, _search_serper),
        (not include_page_content and settings.TAVILY_API_KEY, _search_tavily),
        (settings.JINA_API_KEY, _search_jina),
        (True, _search_ddg_fallback),
    )
    for enabled, search in routes:
        if not enabled:
            continue
        results = search(query, num_results)
        usable = [row for row in _scoped_hits(query, results) if row.get("direct_answer") or row.get("url")]
        if usable:
            return usable
        if not any(row.get("error") for row in results):
            empty_result = True
    if empty_result:
        return [{"message": "No results found for query."}]
    return [{"error": "Web search is unavailable for this turn.", "code": SEARCH_UNAVAILABLE}]

@tool_registry.register(
    name="fetch_web_page",
    workspace="staged",
    scope="web",
    description="Open an exact URL, follow redirects and read the destination. Supports GitHub profiles, repos, files, issues and PRs.",
    parameters_model=PageFetchInput,
    is_safe=True,
    timeout_seconds=2 * WEB_REQUEST_TIMEOUT_SECONDS + 4
)
async def fetch_web_page(url: str) -> Dict[str, Any]:
    """Resolve HTTP redirects before choosing a reader. Preserve the URL used for citations."""
    result: Dict[str, Any] = {"requested_url": url, "url": url}
    try:
        async with httpx.AsyncClient(timeout=WEB_REQUEST_TIMEOUT_SECONDS, trust_env=False) as client:
            final, body, mime = await download_page(url, _validate_public_url, client)
            result.update(url=final, final_url=final)
            github = None
            try:
                github = await fetch_github_profile(final, client)
                if github is None:
                    github = await fetch_github_url_async(final, client=client)
            except (httpx.HTTPError, ValueError):
                result["warning"] = "GitHub API unavailable. Showing page text only."
            if github:
                if github.get("content") or github.get("engine") == "github-html":
                    return {**result, **github}
                result["warning"] = github.get("error", "GitHub API unavailable.")

            if mime.startswith(("text/plain", "text/markdown")):
                content = body.strip()
                engine = "http"
            elif not mime or "html" in mime:
                result["title"] = _extract_title_from_html(body)[:250]
                content = await asyncio.to_thread(trafilatura.extract, body, include_links=True)
                engine = "trafilatura"
            else:
                return {**result, "error": f"Unsupported page type: {mime}"}

            if not content or not content.strip():
                headers = {"Accept": "application/json"}
                if settings.JINA_API_KEY:
                    headers["Authorization"] = f"Bearer {settings.JINA_API_KEY}"
                response = await client.get(f"https://r.jina.ai/{final}", headers=headers)
                response.raise_for_status()
                data = response.json().get("data") or {}
                content = data.get("content")
                result["title"] = data.get("title") or result.get("title", "")
                engine = "jina-reader"
            if not content:
                return {**result, "error": "No readable text found at the destination."}
            return {**result, "engine": engine, "content": content[:PAGE_CONTENT_LIMIT],
                    "truncated": len(content) > PAGE_CONTENT_LIMIT}
    except (ValueError, RuntimeError, httpx.HTTPError) as exc:
        return {**result, "error": f"Page read failed: {exc}"}


_LINK = re.compile(r"""(?<![\w`"'])https?://[^\s<>"'`]+""", re.I)
_READ_INTENT = re.compile(
    r"\b(open|follow|read|summari[sz]e|compare|review|analy[sz]e|check|visit|fetch|inspect|"
    r"explain|list|rank|evaluate|look at|what|which|who|how|best projects|tell me about)\b", re.I,
)
_SKIP_READ = re.compile(
    r"\b(do not|don't|don’t|never|without|offline|no web|example url|placeholder|"
    r"rewrite|translate|format|regex|extract (?:the )?(?:url|link)s?)\b", re.I,
)


def requested_pages(prompt: str) -> list[str]:
    """Prefetch explicit reading requests only. Leave ambiguous mentions to the model."""
    text = re.sub(r"```[\s\S]*?(?:```|$)|`[^`]*`", " ", prompt).strip()
    urls = []
    for match in _LINK.finditer(text):
        url = match.group().rstrip(".,!;")
        while url.endswith(")") and url.count(")") > url.count("("):
            url = url[:-1]
        if url not in urls:
            urls.append(url)
        if len(urls) == 3:
            break
    rest = _LINK.sub("", text).strip(" \n\t.,!?<>")
    if rest and (_SKIP_READ.search(rest) or not _READ_INTENT.search(rest)):
        return []
    return urls


def source_followup(prompt: str, history: list) -> list[str]:
    """Reuse the latest user-requested source for a short continuation."""
    if "://" in prompt or _SKIP_READ.search(prompt) or len(prompt) > 200:
        return []
    if not re.search(r"\b(?:all (?:the |its |his |my |their )?(?:projects|entries|items|repos|repositories|results|pages)|look again|check again|look[s]? properly|"
                     r"that (?:page|site|link|profile)|(?:my|his|their|its) (?:best |top )?(?:projects|repos|repositories))\b", prompt, re.I):
        return []
    for message in reversed(history[-6:]):
        if message.get("role") == "user":
            continue
        tools = (message.get("meta") or {}).get("tools") or []
        for tool in tools:
            if tool.get("name") != "fetch_web_page":
                continue
            result = tool.get("result")
            if isinstance(result, dict):
                url = result.get("final_url") or result.get("url")
                if isinstance(url, str) and url.startswith(("https://", "http://")):
                    return [url]
        break
    return []


def source_search_results(results: list, sources: list[str]) -> list:
    """Keep exact source pages and descendants, with path segment boundaries."""
    if not sources or any(row.get("error") for row in results):
        return results
    matches = []
    for row in results:
        if not row.get("url"):
            continue
        try:
            target = urlsplit(row["url"])
            for source in sources:
                root = urlsplit(source)
                path = root.path.rstrip("/")
                if target.hostname and target.hostname == root.hostname and target.port == root.port and (
                    target.path.rstrip("/") == path or target.path.startswith(path + "/")
                ) and (not root.query or target.query == root.query):
                    matches.append(row)
                    break
        except ValueError:
            continue
    if matches:
        return matches
    if any(row.get("url") for row in results):
        return [{"evidence": "unrelated", "message": "No hits matched the requested source. Identity unverified."}]
    return [{"evidence": "empty", "message": "No results found for query."}]
