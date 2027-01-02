import httpx
import pytest
from unittest.mock import patch, MagicMock
from app.tools.web_search import (
    PAGE_CONTENT_LIMIT, SEARCH_UNAVAILABLE, WEB_REQUEST_TIMEOUT_SECONDS,
    search_results_for_model, search_web, simple_web_query, web_request_key,
)
from app.orchestrator.registry import tool_registry


@pytest.mark.parametrize("prompt,expected", [
    ("cricket score", "cricket score live today"),
    ("What's the latest cricket score?", "What's the latest cricket score live today"),
    ("weather in Delhi", "weather in Delhi"),
    ("What is the latest version of Python?", "What is the latest version of Python"),
    ("Search the web for the Python 3.14 release date", "the Python 3.14 release date"),
    ("Search the web for my earlier cricket analysis", None),
    ("Search the web for a map of the Kyoto subway", None),
    ("Search the web for a timeline of the Apollo missions", None),
    ("Search the web for an interactive map of Kyoto", None),
    ("Explain how cricket scores work", None),
    ("Search the web for cricket scores and compare the teams", None),
    ("Search the web for the release notes and summarize the changes", None),
    ("Search the web for the full text of the release notes", None),
    ("Weather in Delhi, answer using this document", None),
    ("Weather in Delhi, do not search online", None),
])
def test_simple_web_query_routes_only_short_public_lookups(prompt, expected):
    assert simple_web_query(prompt) == expected


def test_search_uses_next_provider_when_primary_returns_no_results():
    hit = {"title": "Recovered result", "url": "https://example.com"}
    with patch("app.core.config.settings.SERPER_API_KEY", "configured"), \
         patch("app.core.config.settings.TAVILY_API_KEY", None), \
         patch("app.core.config.settings.JINA_API_KEY", "configured"), \
         patch("app.tools.web_search._search_serper", return_value=[{"message": "No results found for query."}]), \
         patch("app.tools.web_search._search_jina", return_value=[hit]), \
         patch("app.tools.web_search._search_ddg_fallback") as ddg:
        assert search_web("cricket score") == [hit]
        ddg.assert_not_called()


def test_all_search_routes_unavailable_return_a_terminal_error():
    with patch("app.core.config.settings.SERPER_API_KEY", None), \
         patch("app.core.config.settings.TAVILY_API_KEY", None), \
         patch("app.core.config.settings.JINA_API_KEY", None), \
         patch("app.tools.web_search._search_ddg_fallback", return_value=[{"error": "unavailable"}]):
        error, = search_web("cricket score")
        assert error["code"] == SEARCH_UNAVAILABLE
        assert "unavailable" in error["error"]


def test_search_dispatch_timeout_covers_the_configured_fallback_chain():
    assert tool_registry.get_definition("search_web").timeout_seconds > 5 * WEB_REQUEST_TIMEOUT_SECONDS


def test_detailed_search_gets_page_text_and_snippets_in_one_tavily_request():
    full_text = "A" * (PAGE_CONTENT_LIMIT + 10)
    response = MagicMock(status_code=200)
    response.json.return_value = {"results": [
        {"url": "https://example.com/read", "content": "Excerpt", "raw_content": full_text},
        {"url": "https://example.com/snippet", "content": "Snippet only", "raw_content": None},
    ]}
    tool = tool_registry.get_tool("search_web")
    schema = tool_registry.get_definition("search_web").parameters_schema
    assert schema["properties"]["include_page_content"]["type"] == "BOOLEAN"
    assert "include_page_content" not in schema["required"]
    with patch("app.core.config.settings.SERPER_API_KEY", "serper-test-key"), \
         patch("app.core.config.settings.TAVILY_API_KEY", "tavily-test-key"), \
         patch("httpx.Client.post", return_value=response) as post:
        results = search_results_for_model(tool(query="release changes", include_page_content=True))

    post.assert_called_once()
    assert post.call_args.args == ("https://api.tavily.com/search",)
    assert post.call_args.kwargs["json"]["include_raw_content"] is True
    assert results[0]["page_content"] == full_text[:PAGE_CONTENT_LIMIT] + "…"
    assert results[1]["snippet"] == "Snippet only"
    assert "page_content" not in results[1]


@pytest.mark.parametrize("tavily_key", [None, "tavily-test-key"])
def test_detailed_search_falls_back_to_serper_if_tavily_is_unavailable(tavily_key):
    hit = {"url": "https://example.com", "snippet": "Snippet only"}
    with patch("app.core.config.settings.SERPER_API_KEY", "serper-test-key"), \
         patch("app.core.config.settings.TAVILY_API_KEY", tavily_key), \
         patch("app.tools.web_search._search_tavily", return_value=[{"error": "unavailable"}]) as tavily, \
         patch("app.tools.web_search._search_serper", return_value=[hit]) as serper:
        assert search_web("release changes", include_page_content=True) == [hit]
    assert tavily.call_count == bool(tavily_key)
    serper.assert_called_once()


def test_quick_and_detailed_web_searches_are_distinct_within_the_turn():
    args = {"query": "release changes"}
    quick_key = web_request_key("search_web", args)
    assert quick_key == web_request_key("search_web", {**args, "include_page_content": False})
    assert quick_key != web_request_key("search_web", {**args, "include_page_content": True})


@pytest.mark.asyncio
async def test_reader_uses_local_extraction_before_jina():
    from app.tools.web_search import fetch_web_page
    url = "https://example.com/report"
    page = "<article>Cricket report</article>"
    with patch("app.tools.web_search.download_page", return_value=(url, page, "text/html")), \
         patch("trafilatura.extract", return_value="Cricket report") as extract:
        result = await fetch_web_page(url)
    assert result["content"] == "Cricket report" and result["engine"] == "trafilatura"
    extract.assert_called_once_with(page, include_links=True)


def test_serper_quota_exceeded_cascades_to_tavily():
    mock_serper_fail = MagicMock()
    mock_serper_fail.status_code = 403
    mock_serper_fail.text = '{"message": "Unauthorized or Not enough credits"}'

    mock_tavily_ok = MagicMock()
    mock_tavily_ok.status_code = 200
    mock_tavily_ok.json.return_value = {
        "results": [{"title": "Tavily Recovered Result", "url": "https://example.com", "content": "Recovered content"}]
    }

    def mock_post(url, *args, **kwargs):
        if "serper.dev" in str(url):
            return mock_serper_fail
        return mock_tavily_ok

    with patch("app.core.config.settings.SERPER_API_KEY", "serper-exhausted-key"), \
         patch("app.core.config.settings.TAVILY_API_KEY", "tvly-working-key"), \
         patch("httpx.Client.post", side_effect=mock_post):
        results = search_web("test fallback")
        assert len(results) == 1
        assert results[0]["title"] == "Tavily Recovered Result"

def test_serper_search_mock():
    mock_resp = MagicMock()
    mock_resp.status_code = 200
    mock_resp.json.return_value = {
        "answerBox": {
            "snippet": "FastAPI is a modern, fast web framework for building APIs with Python."
        },
        "knowledgeGraph": {
            "title": "FastAPI",
            "description": "FastAPI is a Web framework for developing RESTful APIs in Python.",
            "descriptionSource": "https://en.wikipedia.org/wiki/FastAPI"
        },
        "organic": [
            {
                "title": "FastAPI Documentation",
                "link": "https://fastapi.tiangolo.com",
                "snippet": "FastAPI framework, high performance, easy to learn."
            }
        ]
    }

    with patch("app.core.config.settings.SERPER_API_KEY", "serper-test-key"), \
         patch("app.core.config.settings.TAVILY_API_KEY", "tavily-test-key"), \
         patch("httpx.Client.post", return_value=mock_resp) as post:
        results = search_web("what is fastapi")
        assert len(results) == 3
        assert results[0]["direct_answer"] == "FastAPI is a modern, fast web framework for building APIs with Python."
        assert "Knowledge Graph: FastAPI" in results[1]["title"]
        assert results[2]["url"] == "https://fastapi.tiangolo.com"
    post.assert_called_once()
    assert post.call_args.args == ("https://google.serper.dev/search",)

def test_jina_search_mock():
    mock_resp = MagicMock()
    mock_resp.status_code = 200
    mock_resp.json.return_value = {
        "code": 200,
        "data": [
            {
                "title": "FastAPI Web Framework",
                "url": "https://fastapi.tiangolo.com",
                "description": "High performance, easy to learn, fast to code."
            }
        ]
    }

    with patch("app.core.config.settings.SERPER_API_KEY", None), \
         patch("app.core.config.settings.TAVILY_API_KEY", None), \
         patch("app.core.config.settings.JINA_API_KEY", "jina-test-key"), \
         patch("httpx.Client.get", return_value=mock_resp):
        results = search_web("what is fastapi")
        assert len(results) == 1
        assert results[0]["title"] == "FastAPI Web Framework"
        assert results[0]["url"] == "https://fastapi.tiangolo.com"

@pytest.mark.asyncio
async def test_jina_reader_fetch_page_mock():
    from app.tools.web_search import fetch_web_page
    mock_resp = MagicMock()
    mock_resp.status_code = 200
    mock_resp.json.return_value = {
        "code": 200,
        "data": {
            "title": "FastAPI Docs",
            "content": "FastAPI is a modern web framework for Python 3.8+."
        }
    }

    url = "https://fastapi.tiangolo.com"
    with patch("app.tools.web_search.download_page", return_value=(url, "", "text/html")), \
         patch("trafilatura.extract", return_value=None), \
         patch("httpx.AsyncClient.get", return_value=mock_resp):
        res = await fetch_web_page(url)
        assert res["title"] == "FastAPI Docs"
        assert "FastAPI is a modern web framework" in res["content"]

def test_tavily_search_mock():
    mock_resp = MagicMock()
    mock_resp.status_code = 200
    mock_resp.json.return_value = {
        "answer": "FastAPI is a modern web framework for Python.",
        "results": [
            {
                "title": "FastAPI Documentation",
                "url": "https://fastapi.tiangolo.com",
                "content": "FastAPI framework, high performance, easy to learn, fast to code, ready for production."
            }
        ]
    }

    with patch("app.core.config.settings.SERPER_API_KEY", None), \
         patch("app.core.config.settings.JINA_API_KEY", None), \
         patch("app.core.config.settings.TAVILY_API_KEY", "tvly-test-key"), \
         patch("httpx.Client.post", return_value=mock_resp):
        results = search_web("what is fastapi")
        assert len(results) == 2
        assert "direct_answer" in results[0]
        assert results[1]["url"] == "https://fastapi.tiangolo.com"

def test_ddg_fallback_mock():
    with patch("app.core.config.settings.SERPER_API_KEY", None), \
         patch("app.core.config.settings.JINA_API_KEY", None), \
         patch("app.core.config.settings.TAVILY_API_KEY", None), \
         patch("app.tools.web_search._search_ddg_fallback") as mock_fallback:
        mock_fallback.return_value = [
            {
                "title": "Python Language",
                "url": "https://python.org",
                "snippet": "Python official website."
            }
        ]
        results = search_web("python")
        assert len(results) == 1
        assert results[0]["title"] == "Python Language"
        assert results[0]["url"] == "https://python.org"

def test_ddg_html_scraper_parsing():
    from app.tools.web_search import _search_ddg_fallback
    mock_resp = MagicMock()
    mock_resp.status_code = 200
    mock_resp.text = """
    <html>
        <body>
            <div class="result">
                <a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fpython.org">Python Programming Language</a>
                <a class="result__snippet">Python is an interpreted, high-level programming language.</a>
            </div>
        </body>
    </html>
    """
    with patch("duckduckgo_search.DDGS", side_effect=Exception("DDGS blocked")), \
         patch("httpx.Client.post", return_value=mock_resp):
        results = _search_ddg_fallback("python", 5)
        assert len(results) == 1
        assert results[0]["title"] == "Python Programming Language"
        assert results[0]["url"] == "https://python.org"
        assert "high-level" in results[0]["snippet"]



@pytest.mark.asyncio
@pytest.mark.parametrize("redirect", [False, True])
async def test_github_profile_read(redirect):
    from app.tools.web_search import fetch_web_page
    profile = "https://github.com/np-19/"
    start = "https://snipr.live/mygithub" if redirect else profile
    seen = []

    def respond(request):
        seen.append(str(request.url))
        if request.url.host == "snipr.live":
            return httpx.Response(302, headers={"Location": profile})
        if request.url.host == "github.com":
            return httpx.Response(200, html="<html>Loading</html>")
        assert request.url.path == "/users/np-19/repos"
        return httpx.Response(200, json=[{"html_url": profile + "project", "language": "Python"}])

    client = httpx.AsyncClient(transport=httpx.MockTransport(respond))
    with patch("httpx.AsyncClient", return_value=client), patch("app.tools.web_search._validate_public_url", side_effect=str):
        result = await fetch_web_page(start)
    assert result["requested_url"] == start and result["final_url"] == profile
    assert result["engine"] == "github-api" and profile + "project" in result["content"]
    assert seen[:-1] == ([start, profile] if redirect else [profile])


@pytest.mark.asyncio
@pytest.mark.parametrize("location", ["http://127.0.0.1/private", "/loop"])
async def test_redirect_guards(location):
    from app.services.url_fetch import download_page
    from app.tools.web_search import _validate_public_url
    seen = []

    def respond(request):
        seen.append(request.url.host)
        return httpx.Response(302, headers={"Location": location})

    async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
        with pytest.raises((ValueError, RuntimeError), match="private|Too many redirects"):
            await download_page("https://1.1.1.1/start", _validate_public_url, client)
    assert set(seen) == {"1.1.1.1"}


def test_requested_pages():
    from app.tools.web_search import requested_pages
    url = "https://example.com/path?q=a&b=2#part"
    assert requested_pages(url) == [url]
    assert requested_pages(f"Compare [one]({url}) with {url}") == [url]
    assert not requested_pages(f"Do not open {url}")
    assert not requested_pages(f"Explain this code: `{url}`")


def test_site_search_rejects_unrelated_fallback_hits():
    hits = [{"url": url} for url in (
        "https://microsoft.com/", "https://github.com/topics/nip-19",
        "https://github.com/np-190", "https://github.com/np-19/project",
    )]
    with patch("app.tools.web_search.settings.SERPER_API_KEY", "test"), \
         patch("app.tools.web_search._search_serper", return_value=hits):
        assert search_web("site:github.com/np-19") == hits[-1:]


@pytest.mark.asyncio
async def test_github_forbidden_reads_repository_pages():
    from app.services.github_url import fetch_github_profile

    def respond(request):
        if request.url.host == "api.github.com":
            return httpx.Response(403, json={"message": "API rate limit exceeded"}, headers={"X-RateLimit-Remaining": "0"})
        page = request.url.params["page"]
        body = f'<a itemprop="name codeRepository" href="/np-19/project-{page}">Project</a>'
        if page == "1":
            body += '<a rel="next">next</a>'
        return httpx.Response(200, html=body)

    async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
        result = await fetch_github_profile("https://github.com/np-19/", client)
    assert "project-1" in result["content"] and "project-2" in result["content"]
    assert result["provider_error"]["x-ratelimit-remaining"] == "0"
    assert result["provider_error"]["reason"] == "API rate limit exceeded"
    assert "403" in result["warning"] and not result["truncated"]


def test_profile_followup_uses_resolved_url():
    from app.tools.web_search import source_followup
    url = "https://github.com/np-19/"
    history = [{"role": "model", "meta": {"tools": [{"name": "fetch_web_page", "result": {"final_url": url}}]}}]
    assert source_followup("nope looks properly all projects", history) == [url]
    assert source_followup("don't open projects", history) == []


def test_source_scope_rejects_similar_names_and_unrelated_hosts():
    from app.tools.web_search import source_search_results
    root = "https://example.org/person"
    other = [{"url": root + "2"}, {"url": "https://other.org/person"}, {"direct_answer": "unverified"}]
    child = {"url": root + "/work"}
    assert source_search_results(other, [root])[0]["evidence"] == "unrelated"
    assert source_search_results(other + [child], [root]) == [child]
    assert source_search_results([], [root])[0]["evidence"] == "empty"
    assert source_search_results(other, []) == other
