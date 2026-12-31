from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock
from uuid import uuid4

import httpx
import pytest

from app.services.github_client import GitHubApiError, GitHubClient
from app.services.github_config import read_github_config
from app.tools import github_tools as tools


def item(path, repo="org/app"):
    return {"path": path, "repository": {"full_name": repo}}


@pytest.fixture
def repo(monkeypatch):
    source = SimpleNamespace(id=str(uuid4()), connection_id="connected", config={
        "owner": "org", "repo": "app", "branch": "main", "path_prefix": "src",
    })
    rows = MagicMock()
    rows.all.return_value = [source]
    client = AsyncMock(spec=GitHubClient)
    client.get_branch_head_sha.return_value = "abc"
    client.get_repo.return_value = {"default_branch": "main"}
    client.search_code.return_value = {"items": [item("src/final.py")], "total_count": 1}
    client.get_file_at_ref.return_value = "first\r\nSome.Func()\r\nsome.func()"
    client.get_recursive_tree.return_value = {"tree": [
        {"type": "blob", "path": name, "size": 40}
        for name in ["src2/outside", "src/../invalid", "src/node_modules/pkg", "src/final.py"]
    ], "truncated": False}
    monkeypatch.setattr(tools, "resolve_github_access_token", AsyncMock(return_value="fixture"))
    return dict(db=SimpleNamespace(scalars=AsyncMock(return_value=rows)), user_id=str(uuid4()),
                space_id=str(uuid4()), github_client=client)


async def test_search_http_contract_and_commit_lines(repo):
    requests = []

    def respond(request):
        requests.append(request)
        assert request.headers["authorization"] == "Bearer fixture"
        path = request.url.path
        if path == "/repos/org/app/branches/main":
            return httpx.Response(200, json={"commit": {"sha": "abc"}})
        if path == "/repos/org/app":
            return httpx.Response(200, json={"default_branch": "main", "full_name": "org/app", "html_url": ""})
        if path == "/search/code":
            assert request.url.params["q"] == '"some.func()" in:file repo:org/app path:src'
            assert request.url.params["per_page"] == "5"
            return httpx.Response(200, json={"total_count": 1, "incomplete_results": False,
                                             "items": [item("src/a b.py", "Org/App")]})
        assert path == "/repos/org/app/contents/src/a b.py"
        assert request.url.params["ref"] == "abc"
        return httpx.Response(200, text="first\r\nSome.Func()\r\nsome.func()")

    repo["github_client"] = GitHubClient(read_github_config(), httpx.MockTransport(respond))
    result = await tools.github_search_code("some.func()", **repo)
    assert result["method"] == "github_search" and not result["truncated"]
    assert [h["line"] for h in result["matches"]] == [2, 3]
    assert result["matches"][0]["url"] == "https://github.com/org/app/blob/abc/src/a%20b.py#L2"
    assert len(requests) == 4


async def test_scope_limits_duplicate_and_incomplete_results(repo):
    client = repo["github_client"]
    client.search_code.return_value = {"items": [
        item("src/final.py", "wrong/repo"), item("src/other.py"), item("src/../outside"),
        item("src/final.py"), item("src/final.py")
    ], "incomplete_results": True}
    result = await tools.github_search_code("some.func()", path="src/final.py", limit=1, **repo)
    assert result["truncated"] and len(result["matches"]) == 1
    client.get_file_at_ref.assert_awaited_once_with("org", "app", "src/final.py", "abc",
                                                   token="fixture", max_bytes=1024 * 1024)
    client.get_recursive_tree.assert_not_awaited()


@pytest.mark.parametrize("failure", ["public", "branch", 401, 403, 422, 429, 503, "timeout", "empty"])
async def test_live_fallback(repo, failure):
    client = repo["github_client"]
    if failure == "public":
        tools.resolve_github_access_token.return_value = None
    elif failure == "branch":
        repo["db"].scalars.return_value.all.return_value[0].config["branch"] = "feature/test"
    elif failure == "timeout":
        client.search_code.side_effect = httpx.ReadTimeout("timeout")
    elif failure == "empty":
        client.search_code.return_value = {"items": [], "total_count": 0}
    else:
        client.search_code.side_effect = GitHubApiError(failure, "unavailable")
    result = await tools.github_search_code("some.func()", **repo)
    assert result["method"] == "live" and result["truncated"]
    assert result["files_searched"] == 1 and result["matches"][0]["path"] == "src/final.py"
    assert "github_read_file" in result["next_step"]
    if failure in ("public", "branch"):
        client.search_code.assert_not_awaited()
    if failure == "branch":
        client.get_branch_head_sha.assert_awaited_once_with("org", "app", "feature/test", token="fixture")


async def test_stale_hit_and_bounded_tree_reads(repo):
    client = repo["github_client"]
    client.get_recursive_tree.return_value["tree"] += [
        {"path": f"src/{i}.py", "type": "blob"} for i in range(400)
    ] + [{"path": "src/needle.py", "type": "blob"}]
    client.get_file_at_ref.side_effect = lambda o, r, p, *a, **kw: "needle" if p == "src/needle.py" else "old"
    result = await tools.github_search_code("needle", **repo)
    assert result["matches"][0]["path"] == "src/needle.py"
    assert result["files_searched"] == 4 and client.get_file_at_ref.await_count == 4
    client.get_branch_head_sha.return_value = "def"
    assert (await tools.github_search_code(".*", **repo))["matches"] == []
    assert client.get_file_at_ref.await_args.args[3] == "def"
    repo["db"].scalars.return_value.all.return_value = []
    assert "error" in await tools.github_search_code("needle", **repo)


async def test_failed_tree_and_limited_file_response(repo):
    client = repo["github_client"]
    client.get_file_at_ref.side_effect = GitHubApiError(404, "missing")
    client.get_recursive_tree.side_effect = GitHubApiError(403, "forbidden")
    assert "github_read_file" in (await tools.github_search_code("needle", **repo))["error"]
    api = GitHubClient(read_github_config(), httpx.MockTransport(lambda req: httpx.Response(200, content=b"abcd")))
    with pytest.raises(GitHubApiError, match="exceeds"):
        await api.get_file_at_ref("org", "app", "src/file", "abc", max_bytes=3)


@pytest.mark.parametrize("path", ["src/../private", "src2", "other", "../src"])
async def test_reject_outside_scope(path, repo):
    assert "error" in await tools.github_search_code("app", path=path, **repo)
    assert "error" in await tools.github_read_file(path=path, **repo)
    assert "error" in await tools.github_list_tree(path=path, **repo)
    assert "error" in await tools.github_list_commits(path=path, **repo)
    repo["github_client"].search_code.assert_not_awaited()
    repo["github_client"].get_file_at_ref.assert_not_awaited()


async def test_invalid_requests(repo):
    for query in ("", "a\nb", "\x00", "a" * 201):
        assert "error" in await tools.github_search_code(query, **repo)
    assert "error" in await tools.github_search_code("a", repo="foreign", **repo)
    assert "error" in await tools.github_search_code("a")
    repo["github_client"].search_code.assert_not_awaited()


async def test_repo_only_turn_searches_then_reads_without_prefetch(repo, monkeypatch):
    from app.orchestrator.agent import AgentOrchestrator
    from app.providers.models import LLMChunk, LLMChunkType
    from evals.test_agent_loop import ToolThenAnswer
    from evals.test_stop_generation import EMPTY_MEMORY, EMPTY_SCOPE

    class CodeLookup(ToolThenAnswer):
        async def stream_chat(self, messages, system_instruction, tools=None, temperature=0.2):
            self.calls.append([tool.name for tool in tools])
            if len(self.calls) <= 2:
                name, args = (
                    ("github_search_code", {"query": "some.func()"})
                    if len(self.calls) == 1 else ("github_read_file", {"path": "src/final.py"})
                )
                yield LLMChunk(type=LLMChunkType.TOOL_CALL, tool_call={
                    "name": name, "args": args, "id": name,
                })
            else:
                yield LLMChunk(type=LLMChunkType.TOKEN, text="Found in src/final.py")
            yield LLMChunk(type=LLMChunkType.DONE)

    provider = CodeLookup()
    db = repo["db"]
    db.commit = AsyncMock()
    session = MagicMock()
    session.return_value.__aenter__.return_value = db
    client = repo["github_client"]
    client.get_file_at_ref.return_value = "some.func()"
    scope = dict(EMPTY_SCOPE, space_name="Code", always_search_kb=True, strict_kb_only=True,
                 space_sources=[dict(id="s", title="org/app", kind="github_repo", status="ready", config={})])
    monkeypatch.setattr(tools, "GitHubClient", lambda cfg: client)
    monkeypatch.setattr("app.orchestrator.agent.LLMProviderRegistry.get_provider", lambda *a, **kw: provider)
    monkeypatch.setattr("app.orchestrator.tool_executor.AsyncSessionLocal", session)
    monkeypatch.setattr("app.orchestrator.tool_executor.ToolExecutor.record_tool_audit", AsyncMock())
    monkeypatch.setattr("app.orchestrator.turn_context.TurnContext.load_scope", AsyncMock(return_value=scope))
    monkeypatch.setattr("app.orchestrator.turn_context.TurnContext.load_summary", AsyncMock(return_value=("", None)))
    monkeypatch.setattr("app.services.memory_context.MemoryContext.load", AsyncMock(return_value=dict(EMPTY_MEMORY)))
    monkeypatch.setattr("app.services.chat_turns.ChatTurnPersistence.save_reply", AsyncMock(return_value=str(uuid4())))
    retrieval = MagicMock()
    monkeypatch.setattr("app.orchestrator.agent.KnowledgeRetrieval", retrieval)
    agent = AgentOrchestrator(db=None, session_id=str(uuid4()), user_id=repo["user_id"],
                              space_id=repo["space_id"], model_id=provider.model_id)
    events = [event async for event in agent.run_stream("Where is some.func() used?", chat_history=[],
                                                        user_message_already_persisted=True)]
    retrieval.assert_not_called()
    assert "github_search_code" in provider.calls[0]
    assert "search_web" not in provider.calls[0]
    assert [e["tool"] for e in events if e["type"] == "tool_end"] == ["github_search_code", "github_read_file"]
    client.search_code.assert_awaited_once()
    assert client.get_file_at_ref.await_count == 2
    assert any(e.get("text") == "Found in src/final.py" for e in events)
    assert events[-1]["type"] == "done"


async def test_bounded_candidates_and_failed_reads_are_not_retried(repo):
    client = repo["github_client"]
    client.search_code.return_value = {"items": [item(f"src/{i}.py") for i in range(9)], "total_count": 9}
    client.get_file_at_ref.side_effect = GitHubApiError(413, "oversized")
    client.get_recursive_tree.return_value["tree"].append({"path": "src/0.py", "type": "blob"})
    result = await tools.github_search_code("missing", **repo)
    assert result["truncated"] and result["files_searched"] == 0 and not result["matches"]
    assert [call.args[2] for call in client.get_file_at_ref.await_args_list] == [
        "src/0.py", "src/1.py", "src/2.py", "src/3.py", "src/4.py", "src/final.py"
    ]


async def test_malformed_search_response_rejected():
    api = GitHubClient(read_github_config(), httpx.MockTransport(
        lambda req: httpx.Response(200, json={"items": [], "total_count": None})))
    with pytest.raises(GitHubApiError, match="Incomplete"):
        await api.search_code("org", "app", "test", path="", token="fixture", limit=5)


@pytest.mark.parametrize("fallback", [False, True])
async def test_connected_private_source_uses_installation_for_every_request(monkeypatch, fallback):
    source = SimpleNamespace(id=uuid4(), connection_id=uuid4(), config={
        "owner": "org", "repo": "private", "branch": "main", "installation_id": "42", "is_private": True,
    })
    rows = MagicMock()
    rows.all.return_value = [source]
    db = SimpleNamespace(scalars=AsyncMock(return_value=rows),
                         scalar=AsyncMock(return_value=SimpleNamespace(installation_id="42")))
    monkeypatch.setattr("app.services.github_connections.is_github_app_configured", lambda config: True)
    client = AsyncMock(spec=GitHubClient)
    client.get_installation_token.return_value = "fixture-installation"
    client.get_branch_head_sha.return_value = "abc"
    client.get_repo.return_value = {"default_branch": "main", "private": True}
    client.search_code.return_value = {"items": [item("lib.py", "org/private")], "total_count": 1}
    if fallback:
        client.search_code.side_effect = GitHubApiError(429, "rate limit")
    client.get_recursive_tree.return_value = {"tree": [{"type": "blob", "path": "lib.py"}], "truncated": False}
    client.get_file_at_ref.return_value = "def run():"
    kwargs = dict(db=db, user_id=str(uuid4()), space_id=str(uuid4()), github_client=client)
    result = await tools.github_search_code("run", **kwargs)
    assert result["method"] == ("live" if fallback else "github_search")
    assert result["matches"][0]["path"] == "lib.py"
    assert (await tools.github_read_file("lib.py", **kwargs))["content"] == "def run():"
    assert "fixture-installation" not in str(result)
    client.get_installation_token.assert_awaited_with("42")
    assert client.get_recursive_tree.await_count == int(fallback)
    for call in client.mock_calls:
        if call[0] != "get_installation_token":
            assert call.kwargs["token"] == "fixture-installation"


@pytest.mark.parametrize("path", ["src/dist/app.js", "src/package-lock.json", "src/icon.png"])
async def test_indexed_candidates_obey_live_file_policy(repo, path):
    client = repo["github_client"]
    client.search_code.return_value = {"items": [item(path)], "total_count": 1}
    client.get_recursive_tree.return_value["tree"].append({"path": path, "type": "blob"})
    result = await tools.github_search_code("some.func()", **repo)
    assert {hit["path"] for hit in result["matches"]} == {"src/final.py"}
    assert all(call.args[2] != path for call in client.get_file_at_ref.await_args_list)


async def test_casefold_expansion_preserves_original_snippet(repo):
    repo["github_client"].get_file_at_ref.return_value = "ß" * 180 + "Straße"
    result = await tools.github_search_code("STRASSE", **repo)
    assert result["matches"][0]["text"] == "ß" * 100 + "Straße"


async def test_direct_github_commits_and_pr_tools_in_space(repo, monkeypatch):
    from app.orchestrator.agent import AgentOrchestrator
    from app.providers.models import LLMChunk, LLMChunkType
    from evals.test_agent_loop import ToolThenAnswer
    from evals.test_stop_generation import EMPTY_MEMORY, EMPTY_SCOPE

    class DirectHistoryLookup(ToolThenAnswer):
        async def stream_chat(self, messages, system_instruction, tools=None, temperature=0.2):
            self.calls.append([tool.name for tool in (tools or [])])
            if len(self.calls) == 1:
                yield LLMChunk(type=LLMChunkType.TOOL_CALL, tool_call={
                    "name": "github_list_commits", "args": {"limit": 5}, "id": "c1",
                })
                yield LLMChunk(type=LLMChunkType.TOOL_CALL, tool_call={
                    "name": "github_get_pr_or_issue", "args": {"kind": "pr", "state": "open"}, "id": "c2",
                })
            else:
                yield LLMChunk(type=LLMChunkType.TOKEN, text="Checked commits and PRs.")
            yield LLMChunk(type=LLMChunkType.DONE)

    provider = DirectHistoryLookup()
    db = repo["db"]
    db.commit = AsyncMock()
    session = MagicMock()
    session.return_value.__aenter__.return_value = db
    client = repo["github_client"]
    client.list_commits.return_value = [
        {"sha": "abc1234", "short_sha": "abc1234", "message": "init", "author": "dev", "date": "2026-01-01", "html_url": "https://github.com/org/app/commit/abc1234"}
    ]
    client.list_issues_and_prs.return_value = [
        {"number": 7, "kind": "pr", "title": "Fix bug", "state": "open", "author": "dev", "updated_at": "2026-01-01", "html_url": "https://github.com/org/app/pull/7"}
    ]
    scope = dict(EMPTY_SCOPE, space_name="Code", always_search_kb=True, strict_kb_only=True,
                 space_sources=[dict(id="s", title="org/app", kind="github_repo", status="ready", config={})])
    monkeypatch.setattr(tools, "GitHubClient", lambda cfg: client)
    monkeypatch.setattr("app.orchestrator.agent.LLMProviderRegistry.get_provider", lambda *a, **kw: provider)
    monkeypatch.setattr("app.orchestrator.tool_executor.AsyncSessionLocal", session)
    monkeypatch.setattr("app.orchestrator.tool_executor.ToolExecutor.record_tool_audit", AsyncMock())
    monkeypatch.setattr("app.orchestrator.turn_context.TurnContext.load_scope", AsyncMock(return_value=scope))
    monkeypatch.setattr("app.orchestrator.turn_context.TurnContext.load_summary", AsyncMock(return_value=("", None)))
    monkeypatch.setattr("app.services.memory_context.MemoryContext.load", AsyncMock(return_value=dict(EMPTY_MEMORY)))
    monkeypatch.setattr("app.services.chat_turns.ChatTurnPersistence.save_reply", AsyncMock(return_value=str(uuid4())))
    monkeypatch.setattr("app.orchestrator.agent.KnowledgeRetrieval", MagicMock())

    agent = AgentOrchestrator(db=None, session_id=str(uuid4()), user_id=repo["user_id"],
                              space_id=repo["space_id"], model_id=provider.model_id)
    events = [e async for e in agent.run_stream("Recent commits and open PRs?", chat_history=[],
                                                user_message_already_persisted=True)]

    assert {"github_list_commits", "github_get_pr_or_issue"} <= set(provider.calls[0])
    assert [e["tool"] for e in events if e["type"] == "tool_end"] == ["github_list_commits", "github_get_pr_or_issue"]
    assert agent.loop_limiter.current_turn == 1
    client.list_commits.assert_awaited_once()
    client.list_issues_and_prs.assert_awaited_once()
    assert events[-1]["type"] == "done"
