"""Tests for local tarball snapshot cache, ripgrep/glob/read repo tools, ad-hoc URLs, and parallel execution."""
import asyncio
import io
import shutil
import tarfile
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock
from uuid import uuid4

import httpx
import pytest

from app.services import github_snapshot
from app.services.github_client import GitHubApiError, GitHubClient
from app.services.github_config import read_github_config
from app.services.repo_inspector import build_repo_map
from app.tools import github_tools as tools


def _make_tarball(entries: list[tuple[str, bytes, int | None]]) -> bytes:
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w:gz") as tf:
        for name, data, link_type in entries:
            info = tarfile.TarInfo(f"org-app-abc/{name}")
            if link_type is not None:
                info.type = link_type
                info.linkname = "/etc/passwd"
                tf.addfile(info)
            else:
                info.size = len(data)
                tf.addfile(info, io.BytesIO(data))
    return buf.getvalue()


@pytest.fixture
def snapshot_repo(tmp_path, monkeypatch):
    monkeypatch.setattr(github_snapshot, "SNAPSHOT_CACHE_DIR", tmp_path)
    tar_bytes = _make_tarball([
        ("README.md", b"# Demo App\nSee src/auth/login.py\n", None),
        ("src/auth/login.py", b"def authenticate(user):\n    return verify_token(user)\n", None),
        ("src/auth/tokens.py", b"def verify_token(u):\n    return bool(u)\n", None),
        ("src/main.ts", b"import { init } from './boot';\nexport const start = () => init();\n", None),
        ("node_modules/pkg/index.js", b"authenticate('ignored');\n", None),
        ("assets/logo.png", b"\x89PNG\r\n\x1a\n\x00\x00", None),
        ("src/evil_link", b"", tarfile.SYMTYPE),
        ("../outside.txt", b"secret", None),
    ])
    source = SimpleNamespace(
        id=str(uuid4()), connection_id="connected",
        config={"owner": "org", "repo": "app", "branch": "main", "path_prefix": ""},
    )
    rows = MagicMock()
    rows.all.return_value = [source]
    client = AsyncMock(spec=GitHubClient)
    client.get_repo.return_value = {"default_branch": "main", "private": False}
    client.get_branch_head_sha.return_value = "abc123"
    client.download_tarball.return_value = tar_bytes
    client.get_file_at_ref.side_effect = GitHubApiError(404, "not found")
    monkeypatch.setattr(tools, "resolve_github_access_token", AsyncMock(return_value="fixture"))
    return dict(
        db=SimpleNamespace(scalars=AsyncMock(return_value=rows)),
        user_id=str(uuid4()),
        space_id=str(uuid4()),
        github_client=client,
    )


async def test_snapshot_extraction_filters_and_caches(snapshot_repo, tmp_path):
    res = await tools.repo_list_files(depth=2, **snapshot_repo)
    assert res["method"] == "snapshot"
    paths = {e["path"]: e for e in res["entries"]}
    assert "src" in paths and paths["src"]["type"] == "tree"
    assert "README.md" in paths
    assert "node_modules" not in paths
    assert not (tmp_path / "outside.txt").exists()

    # Second call hits local cache without re-downloading tarball
    glob_res = await tools.repo_list_files(glob="*auth*", **snapshot_repo)
    assert {e["path"] for e in glob_res["entries"]} == {"src/auth/login.py", "src/auth/tokens.py"}
    snapshot_repo["github_client"].download_tarball.assert_awaited_once()


async def test_repo_grep_ripgrep_and_python_fallback(snapshot_repo, monkeypatch):
    if shutil.which("rg"):
        rg_res = await tools.repo_grep("verify_token", glob="*.py", context_lines=1, **snapshot_repo)
        assert rg_res["method"] == "ripgrep"
        assert {m["path"] for m in rg_res["matches"]} == {"src/auth/login.py", "src/auth/tokens.py"}
        assert rg_res["matches"][0]["url"].startswith("https://github.com/org/app/blob/abc123/")

    monkeypatch.setattr("app.services.repo_inspector.shutil.which", lambda _name: None)
    py_res = await tools.repo_grep("verify_token|start", is_regex=True, **snapshot_repo)
    assert py_res["method"] == "python_grep"
    assert {m["path"] for m in py_res["matches"]} == {"src/auth/login.py", "src/auth/tokens.py", "src/main.ts"}


async def test_repo_read_file_numbered_lines_and_scope(snapshot_repo):
    read_res = await tools.repo_read_file(path="src/auth/login.py", start_line=1, end_line=2, **snapshot_repo)
    assert read_res["content"] == "1: def authenticate(user):\n2:     return verify_token(user)"
    assert read_res["url"] == "https://github.com/org/app/blob/abc123/src/auth/login.py#L1-L2"

    for bad in ("../etc/passwd", "src/evil_link", "node_modules/pkg/index.js"):
        assert "error" in await tools.repo_read_file(path=bad, **snapshot_repo)


async def test_tarball_redirect_strips_auth_and_enforces_size_cap():
    seen_headers = []

    def handler(req: httpx.Request) -> httpx.Response:
        seen_headers.append((req.url.host, "authorization" in req.headers))
        if req.url.host == "api.github.com":
            return httpx.Response(302, headers={"location": "https://codeload.github.com/org/app/tar.gz/abc"})
        return httpx.Response(200, content=b"0123456789")

    client = GitHubClient(read_github_config(), httpx.MockTransport(handler))
    data = await client.download_tarball("org", "app", "abc", token="secret", max_bytes=100)
    assert data == b"0123456789"
    assert seen_headers == [("api.github.com", True), ("codeload.github.com", False)]

    with pytest.raises(GitHubApiError, match="exceeds"):
        await client.download_tarball("org", "app", "abc", token="secret", max_bytes=5)


async def test_oversized_repo_falls_back_to_api_only(snapshot_repo, monkeypatch):
    client = snapshot_repo["github_client"]
    client.download_tarball.side_effect = GitHubApiError(413, "too large")
    client.get_recursive_tree.return_value = {
        "truncated": True,
        "tree": [{"type": "blob", "path": "src/big.py", "size": 100}],
    }
    client.search_code.return_value = {"items": [{"path": "src/big.py"}], "total_count": 1}
    client.get_file_at_ref.side_effect = None
    client.get_file_at_ref.return_value = "def big():\n    return 1"

    tree = await tools.repo_list_files(**snapshot_repo)
    assert tree["method"] == "api_only" and tree["truncated"] is True
    grep_res = await tools.repo_grep("big", **snapshot_repo)
    assert grep_res["method"] == "api_only" and grep_res["matches"][0]["path"] == "src/big.py"
    read_res = await tools.repo_read_file(path="src/big.py", **snapshot_repo)
    assert "1: def big():" in read_res["content"]


async def test_adhoc_public_repo_in_regular_chat_and_private_block(snapshot_repo, monkeypatch):
    from app.orchestrator.agent import AgentOrchestrator
    from app.providers.models import LLMChunk, LLMChunkType
    from evals.test_agent_loop import ToolThenAnswer
    from evals.test_stop_generation import EMPTY_MEMORY, EMPTY_SCOPE

    class AdhocLookup(ToolThenAnswer):
        async def stream_chat(self, messages, system_instruction, tools=None, temperature=0.2):
            self.calls.append([tool.name for tool in tools])
            if len(self.calls) == 1:
                assert "<ReferencedGitHubRepos>" in system_instruction
                yield LLMChunk(type=LLMChunkType.TOOL_CALL, tool_call={
                    "name": "repo_grep", "args": {"query": "verify_token"}, "id": "g1",
                })
            else:
                yield LLMChunk(type=LLMChunkType.TOKEN, text="Found verify_token in src/auth/login.py")
            yield LLMChunk(type=LLMChunkType.DONE)

    provider = AdhocLookup()
    client = snapshot_repo["github_client"]
    monkeypatch.setattr(tools, "get_shared_github_client", lambda _cfg: client)
    monkeypatch.setattr(tools, "resolve_optional_user_token", AsyncMock(return_value=None))
    monkeypatch.setattr("app.orchestrator.agent.LLMProviderRegistry.get_provider", lambda *a, **kw: provider)
    monkeypatch.setattr("app.orchestrator.tool_executor.ToolExecutor.record_tool_audit", AsyncMock())
    monkeypatch.setattr("app.orchestrator.turn_context.TurnContext.load_scope", AsyncMock(return_value=dict(EMPTY_SCOPE)))
    monkeypatch.setattr("app.orchestrator.turn_context.TurnContext.load_summary", AsyncMock(return_value=("", None)))
    monkeypatch.setattr("app.services.memory_context.MemoryContext.load", AsyncMock(return_value=dict(EMPTY_MEMORY)))
    monkeypatch.setattr("app.services.chat_turns.ChatTurnPersistence.save_reply", AsyncMock(return_value=str(uuid4())))

    agent = AgentOrchestrator(db=None, session_id=str(uuid4()), user_id=snapshot_repo["user_id"], space_id=None, model_id=provider.model_id)
    events = [e async for e in agent.run_stream(
        "Explain https://github.com/org/app/blob/main/src/auth/login.py",
        chat_history=[], user_message_already_persisted=True,
    )]
    assert "repo_grep" in provider.calls[0]
    assert any(e["type"] == "tool_end" and e["tool"] == "repo_grep" and not e["error"] for e in events)
    assert events[-1]["type"] == "done"

    # Private repos are blocked in ad-hoc mode
    client.get_repo.return_value = {"default_branch": "main", "private": True}
    priv_res = await tools.repo_grep("verify_token", adhoc_repos=[{"owner": "org", "repo": "secret"}])
    assert "private" in priv_res["error"].lower()


async def test_parallel_safe_tool_execution_preserves_order():
    from app.orchestrator.loop_limiter import LoopLimiter
    from app.orchestrator.registry import tool_registry
    from app.orchestrator.retrieval_policy import RetrievalPolicy
    from app.orchestrator.tool_executor import ToolExecutor, ValidatedCall
    from app.orchestrator.turn_state import TurnState

    entered = 0
    both_running = asyncio.Event()

    async def fake_invoke(defn, args, **kwargs):
        nonlocal entered
        entered += 1
        if entered == 2:
            both_running.set()
        await asyncio.wait_for(both_running.wait(), timeout=2.0)
        return {"path": args["path"]}

    executor = ToolExecutor(TurnState(), LoopLimiter(), "u1", "s1", None, None, RetrievalPolicy(github=True))
    executor.invoke = fake_invoke
    executor.record_tool_audit = AsyncMock()
    defn = tool_registry.get_definition("repo_read_file")
    calls = [
        ValidatedCall(defn, {"id": "c1", "name": "repo_read_file", "args": {"path": "a.py"}}, {"path": "a.py"}),
        ValidatedCall(defn, {"id": "c2", "name": "repo_read_file", "args": {"path": "b.py"}}, {"path": "b.py"}),
    ]
    events = [ev async for ev in executor.execute(calls, set())]
    assert [ev["args"]["path"] for ev in events if ev["type"] == "tool_end"] == ["a.py", "b.py"]


def test_repo_map_and_lru_eviction(tmp_path):
    repo_map = build_repo_map(["README.md", "package.json", "src/a.ts", "src/b.ts", "docs/guide.md"])
    assert "src/ (2 files)" in repo_map and "README.md" in repo_map

    for idx, mtime in enumerate((100.0, 200.0, 300.0)):
        d = tmp_path / f"snap_{idx}"
        (d / "files").mkdir(parents=True)
        (d / "files" / "data.txt").write_bytes(b"x" * 100)
        ready = d / ".ready"
        ready.write_text("1")
        import os
        os.utime(ready, (mtime, mtime))

    github_snapshot._evict_lru(tmp_path, 150, keep_key="snap_2")
    assert not (tmp_path / "snap_0").exists()
    assert (tmp_path / "snap_2").exists()
