import asyncio
import io
import tarfile
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock
from uuid import uuid4

import pytest

from app.services import github_search, source_sync
from app.tools import github_tools as tools


def archive(files):
    output = io.BytesIO()
    with tarfile.open(fileobj=output, mode="w:gz") as tar:
        for path, data in files.items():
            info = tarfile.TarInfo("repo-sha/" + path)
            info.size = len(data)
            tar.addfile(info, io.BytesIO(data))
    return output.getvalue()


@pytest.fixture
def repo(monkeypatch):
    source = SimpleNamespace(id=str(uuid4()), connection_id=None, config={
        "owner": "org", "repo": "app", "branch": "feature/test", "path_prefix": "src",
    })
    rows = MagicMock()
    rows.all.return_value = [source]
    client = AsyncMock()
    client.get_branch_head_sha.return_value = "abc"
    client.download_tarball.return_value = archive({
        **{f"src/{i}.py": b"unrelated" for i in range(310)},
        "src/a b.py": b"first\r\nSome.Func()\r\nsome.func()",
        "src/final.py": b"some.func()",
        "src/binary": b"some.func()\0",
        "src/../outside": b"some.func()",
        "src/node_modules/d.js": b"some.func()",
        "src2/outside": b"some.func()",
    })
    monkeypatch.setattr(tools, "resolve_github_access_token", AsyncMock(return_value=None))
    monkeypatch.setattr(tools, "snapshots", github_search.SnapshotCache())
    return dict(db=SimpleNamespace(scalars=AsyncMock(return_value=rows)), user_id=str(uuid4()),
                space_id=str(uuid4()), github_client=client)


@pytest.mark.parametrize("fallback", [False, True])
async def test_search_beyond_300_and_line_citations(repo, fallback, monkeypatch):
    if fallback:
        monkeypatch.setattr(github_search.shutil, "which", lambda name: None)
    result = await tools.github_search_code("some.func()", **repo)
    assert result["files_searched"] == 312
    assert result["branch"] == "feature/test"
    assert [h["line"] for h in result["matches"]] == [2, 3, 1]
    assert result["matches"][0]["url"] == "https://github.com/org/app/blob/abc/src/a%20b.py#L2"
    assert not result["truncated"]
    assert (await tools.github_search_code("some.func()", limit=2, **repo))["truncated"]
    assert (await tools.github_search_code(".*", **repo))["matches"] == []
    assert (await tools.github_search_code("-n", **repo))["matches"] == []
    assert (await tools.github_search_code("some.func()", path="src/final.py", **repo))["files_searched"] == 1


async def test_snapshot_reauthorizes_and_refreshes(repo):
    client = repo["github_client"]
    await asyncio.gather(*(tools.github_search_code("first", **repo) for _ in range(2)))
    client.download_tarball.assert_awaited_once_with("org", "app", "abc", token=None)
    assert client.get_branch_head_sha.await_count == 2
    client.get_branch_head_sha.return_value = "def"
    client.download_tarball.return_value = archive({"src/new": b"second"})
    assert not (await tools.github_search_code("first", **repo))["matches"]
    await tools.github_search_code("second", **{**repo, "user_id": str(uuid4())})
    assert client.download_tarball.await_count == 3
    repo["db"].scalars.return_value.all.return_value = []
    assert "error" in await tools.github_search_code("second", **repo)


@pytest.mark.parametrize("path", ["src/../private", "src2", "other", "../src"])
async def test_reject_outside_scope(path, repo):
    assert "error" in await tools.github_search_code("app", path=path, **repo)
    assert "error" in await tools.github_read_file(path=path, **repo)
    assert "error" in await tools.github_list_tree(path=path, **repo)
    assert "error" in await tools.github_list_commits(path=path, **repo)
    repo["github_client"].download_tarball.assert_not_awaited()


async def test_invalid_requests_and_snapshot_limits(repo, monkeypatch):
    for query in ("", "a\nb", "\x00", "a" * 201):
        assert "error" in await tools.github_search_code(query, **repo)
    assert "error" in await tools.github_search_code("a", repo="foreign", **repo)
    assert "error" in await tools.github_search_code("a")
    monkeypatch.setattr(source_sync, "MAX_REPO_TOTAL_BYTES", 3)
    assert "too large" in (await tools.github_search_code("a", **repo))["error"]
    assert not tools.snapshots.items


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
    monkeypatch.setattr("app.services.chat_turns.ChatTurnPersistence.save_reply", AsyncMock(return_value=None))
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
    client.download_tarball.assert_awaited_once()
    client.get_file_at_ref.assert_awaited_once()
    assert any(e.get("text") == "Found in src/final.py" for e in events)
