import pytest
from unittest.mock import patch, MagicMock
from app.tools.web_search import SEARCH_UNAVAILABLE, WEB_REQUEST_TIMEOUT_SECONDS, search_web, simple_web_query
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


def test_reader_falls_back_to_local_extraction_when_jina_fails():
    from app.tools.web_search import fetch_web_page
    jina = MagicMock(status_code=503)
    page = MagicMock(status_code=200, text="<article>Cricket report</article>")
    with patch("httpx.Client.get", side_effect=[jina, page]), \
         patch("trafilatura.extract", return_value="Cricket report") as extract:
        result = fetch_web_page("https://example.com/report")
    assert result["content"] == "Cricket report" and result["engine"] == "trafilatura"
    extract.assert_called_once_with(page.text, include_links=True)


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
         patch("httpx.Client.post", return_value=mock_resp):
        results = search_web("what is fastapi")
        assert len(results) == 3
        assert results[0]["direct_answer"] == "FastAPI is a modern, fast web framework for building APIs with Python."
        assert "Knowledge Graph: FastAPI" in results[1]["title"]
        assert results[2]["url"] == "https://fastapi.tiangolo.com"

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
         patch("app.core.config.settings.JINA_API_KEY", "jina-test-key"), \
         patch("httpx.Client.get", return_value=mock_resp):
        results = search_web("what is fastapi")
        assert len(results) == 1
        assert results[0]["title"] == "FastAPI Web Framework"
        assert results[0]["url"] == "https://fastapi.tiangolo.com"

def test_jina_reader_fetch_page_mock():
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

    with patch("httpx.Client.get", return_value=mock_resp):
        res = fetch_web_page("https://fastapi.tiangolo.com")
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

