import re
from typing import Optional, List, Dict, Any
from pydantic import BaseModel, Field
import httpx
import trafilatura

from app.core.config import settings
from app.orchestrator.registry import tool_registry

class WebSearchInput(BaseModel):
    query: str = Field(description="Search terms to look up on the web.")
    num_results: int = Field(default=5, ge=1, le=8, description="Number of search results to retrieve.")

class PageFetchInput(BaseModel):
    url: str = Field(description="The full HTTP/HTTPS URL of the web page to read.")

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
        with httpx.Client(timeout=8.0) as client:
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
            
        with httpx.Client(timeout=8.0) as client:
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

def _search_tavily(query: str, num_results: int) -> List[Dict[str, str]]:
    """Tavily AI Search: High-precision agent search with clean snippets and direct answers."""
    try:
        url = "https://api.tavily.com/search"
        payload = {
            "api_key": settings.TAVILY_API_KEY,
            "query": query,
            "search_depth": "basic",
            "include_answer": True,
            "max_results": num_results
        }
        with httpx.Client(timeout=8.0) as client:
            resp = client.post(url, json=payload)
            if resp.status_code != 200:
                return [{"error": f"Tavily search returned status {resp.status_code}: {resp.text}"}]
            
            data = resp.json()
            results = []
            if data.get("answer"):
                results.append({"direct_answer": data["answer"], "engine": "tavily"})
                
            for r in data.get("results", []):
                results.append({
                    "title": r.get("title", ""),
                    "url": r.get("url", ""),
                    "snippet": r.get("content", ""),
                    "engine": "tavily"
                })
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
        with DDGS() as ddgs:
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
        with httpx.Client(timeout=8.0, follow_redirects=True) as client:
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
    except Exception:
        pass

    return [{
        "message": "No search results returned from free search. For 100% reliable AI search without scraper blocks, add TAVILY_API_KEY in .env (Free, no credit card required at tavily.com)."
    }]

@tool_registry.register(
    name="search_web",
    description="Searches the live internet for current events, technical documentation, and facts.",
    parameters_model=WebSearchInput,
    is_safe=True,
    timeout_seconds=10.0
)
def search_web(query: str, num_results: int = 5) -> List[Dict[str, str]]:
    """
    Web Search Cascade:
    1. Serper.dev Google Search (1st preference if SERPER_API_KEY is configured in .env).
    2. Tavily AI Search (3rd preference if TAVILY_API_KEY is configured in .env - 1,000 free searches/mo).
    3. Jina AI Search (2nd preference if JINA_API_KEY is configured in .env - 10M free tokens).
    4. DuckDuckGo Scraper (zero-config fallback via DDGS + lxml HTML scraper).
    """
    if settings.SERPER_API_KEY:
        res = _search_serper(query, num_results)
        if res and not (len(res) == 1 and "error" in res[0]):
            return res
            
    if settings.TAVILY_API_KEY:
        res = _search_tavily(query, num_results)
        if res and not (len(res) == 1 and "error" in res[0]):
            return res

    if settings.JINA_API_KEY:
        res = _search_jina(query, num_results)
        if res and not (len(res) == 1 and "error" in res[0]):
            return res

    return _search_ddg_fallback(query, num_results)

@tool_registry.register(
    name="fetch_web_page",
    description="Downloads and extracts the main text content from a specific web URL, stripping boilerplate.",
    parameters_model=PageFetchInput,
    is_safe=True,
    timeout_seconds=10.0
)
def fetch_web_page(url: str) -> Dict[str, str]:
    """
    Fetches clean text/markdown from a web URL.
    1. Primary: Jina Reader (r.jina.ai) for full JS execution and clean Markdown (works with or without JINA_API_KEY).
    2. Fallback: Trafilatura + httpx for local CPU extraction.
    """
    # 1. Primary: Jina Reader (Executes JS, cleans ads, converts to markdown)
    try:
        jina_url = f"https://r.jina.ai/{url}"
        headers = {"Accept": "application/json"}
        if settings.JINA_API_KEY:
            headers["Authorization"] = f"Bearer {settings.JINA_API_KEY}"
            
        with httpx.Client(timeout=8.0, follow_redirects=True) as client:
            resp = client.get(jina_url, headers=headers)
            if resp.status_code == 200:
                data = resp.json()
                content = data.get("data", {}).get("content", "")
                if content:
                    trimmed = content[:4000] + ("..." if len(content) > 4000 else "")
                    return {
                        "url": url,
                        "title": data.get("data", {}).get("title", ""),
                        "content": trimmed,
                        "engine": "jina-reader"
                    }
    except Exception:
        pass

    # 2. Local Fallback with Trafilatura + httpx
    try:
        downloaded = trafilatura.fetch_url(url)
        if not downloaded:
            # Fallback with httpx
            with httpx.Client(timeout=8.0, follow_redirects=True) as client:
                res = client.get(url, headers={"User-Agent": "Mozilla/5.0"})
                downloaded = res.text
        
        extracted_text = trafilatura.extract(downloaded, include_links=True)
        if not extracted_text:
            return {"url": url, "content": "Could not extract readable article text from page."}
            
        # Limit text size to prevent context overflow (max 4000 chars)
        trimmed_content = extracted_text[:4000] + ("..." if len(extracted_text) > 4000 else "")
        return {
            "url": url,
            "content": trimmed_content,
            "engine": "trafilatura"
        }
    except Exception as e:
        return {"url": url, "error": f"Failed to fetch page: {str(e)}"}
