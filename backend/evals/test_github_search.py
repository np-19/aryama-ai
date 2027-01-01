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

    import os
    import time
    now = time.time()
    for idx, age in enumerate((7200.0, 200.0, 10.0)):
        d = tmp_path / f"snap_{idx}"
        (d / "files").mkdir(parents=True)
        (d / "files" / "data.txt").write_bytes(b"x" * 100)
        ready = d / ".ready"
        ready.write_text("1")
        ts = now - age
        os.utime(ready, (ts, ts))

    # TTL=3600 evicts snap_0 (age 7200s), then LRU 150B cap evicts snap_1, keeping snap_2
    github_snapshot._evict_lru(tmp_path, 150, keep_key="snap_2", ttl_seconds=3600)
    assert not (tmp_path / "snap_0").exists()
    assert not (tmp_path / "snap_1").exists()
    assert (tmp_path / "snap_2").exists()


async def test_snapshot_respects_settings_limits_and_ttl(snapshot_repo, tmp_path, monkeypatch):
    from app.core.config import settings

    monkeypatch.setattr(settings, "GITHUB_SNAPSHOT_TTL_SECONDS", 60)
    res1 = await tools.repo_list_files(depth=2, **snapshot_repo)
    assert res1["method"] == "snapshot"
    snapshot_repo["github_client"].download_tarball.assert_awaited_once()

    # Age the .ready file past TTL -> forces re-download
    import os, time
    for ready in tmp_path.rglob(".ready"):
        old = time.time() - 120
        os.utime(ready, (old, old))
    await tools.repo_list_files(depth=2, **snapshot_repo)
    assert snapshot_repo["github_client"].download_tarball.await_count == 2

    # Lower tarball limit -> 413 fallback reports configured MB
    monkeypatch.setattr(settings, "GITHUB_SNAPSHOT_MAX_TARBALL_MB", 1)
    snapshot_repo["github_client"].download_tarball.side_effect = GitHubApiError(413, "too large")
    snap = await github_snapshot.ensure_repo_snapshot(
        snapshot_repo["github_client"], "org", "app", "new_sha", cache_dir=tmp_path,
    )
    assert snap.mode == "api_only" and "1 MB" in (snap.reason or "")


async def test_new_commit_evicts_older_commit_of_same_repo_only(tmp_path):
    tar_bytes = _make_tarball([("README.md", b"# Demo\n", None)])
    client = AsyncMock(spec=GitHubClient)
    client.download_tarball.return_value = tar_bytes

    s_other = await github_snapshot.ensure_repo_snapshot(client, "other", "repo", "sha_other", cache_dir=tmp_path)
    s_v1 = await github_snapshot.ensure_repo_snapshot(client, "org", "app", "sha_v1", cache_dir=tmp_path)
    assert s_other.root.parent.exists() and s_v1.root.parent.exists()

    s_v2 = await github_snapshot.ensure_repo_snapshot(client, "org", "app", "sha_v2", cache_dir=tmp_path)
    assert s_v2.root.parent.exists()
    assert not s_v1.root.parent.exists()
    assert s_other.root.parent.exists()


async def test_rg_subprocess_strips_secrets_and_tarball_streams_to_disk(tmp_path, monkeypatch):
    from app.services import repo_inspector

    monkeypatch.setenv("GEMINI_API_KEY", "secret-should-not-leak")
    captured_envs = []

    class FakeProc:
        returncode = 0

        async def communicate(self):
            return b"", b""

    async def fake_exec(*argv, **kwargs):
        captured_envs.append(kwargs.get("env"))
        return FakeProc()

    monkeypatch.setattr("app.services.repo_inspector.shutil.which", lambda _n: "/usr/bin/rg")
    monkeypatch.setattr("app.services.repo_inspector.asyncio.create_subprocess_exec", fake_exec)
    await repo_inspector.grep_local_files(tmp_path, owner="org", repo="app", branch="main", commit_sha="abc", query="hi")
    assert captured_envs and "GEMINI_API_KEY" not in captured_envs[0]

    tar_bytes = _make_tarball([("README.md", b"# Streamed\n", None)])
    client = GitHubClient(read_github_config(), httpx.MockTransport(lambda _r: httpx.Response(200, content=tar_bytes)))
    snap = await github_snapshot.ensure_repo_snapshot(client, "org", "app", "stream1", cache_dir=tmp_path)
    assert snap.mode == "local" and (snap.root / "README.md").read_text() == "# Streamed\n"
    assert not list(tmp_path.glob("dl_*.tar.gz"))


async def test_commit_diff_compare_and_pr_review_comments(snapshot_repo):
    def handler(req: httpx.Request) -> httpx.Response:
        if req.url.path == "/repos/org/app/commits/abc123":
            return httpx.Response(200, json={
                "sha": "abc123", "html_url": "https://github.com/org/app/commit/abc123",
                "commit": {"message": "Fix bug\n\nDetails", "author": {"name": "dev", "date": "2027-01-01T00:00:00Z"}},
                "stats": {"total": 3, "additions": 2, "deletions": 1},
                "files": [{"filename": "a.py", "status": "modified", "additions": 2, "deletions": 1, "patch": "@@ -1 +1 @@\n-old\n+new"}],
            })
        if req.url.path == "/repos/org/app/compare/main...feat":
            return httpx.Response(200, json={
                "status": "ahead", "ahead_by": 1, "behind_by": 0, "total_commits": 1,
                "html_url": "https://github.com/org/app/compare/main...feat",
                "commits": [{"sha": "def456", "html_url": "https://github.com/org/app/commit/def456",
                             "commit": {"message": "Feat", "author": {"name": "dev", "date": "2027-01-01T00:00:00Z"}}}],
                "files": [{"filename": "b.py", "status": "added", "additions": 5, "deletions": 0, "patch": "+def f(): pass"}],
            })
        if req.url.path == "/repos/org/app/issues/7":
            return httpx.Response(200, json={
                "number": 7, "title": "PR 7", "state": "open", "body": "desc",
                "user": {"login": "alice"}, "html_url": "https://github.com/org/app/pull/7",
                "updated_at": "2027-01-01T00:00:00Z", "pull_request": {"url": "..."},
            })
        if req.url.path == "/repos/org/app/issues/7/comments":
            return httpx.Response(200, json=[])
        if req.url.path == "/repos/org/app/pulls/7/comments":
            return httpx.Response(200, json=[{
                "user": {"login": "bob"}, "path": "a.py", "line": 12,
                "body": "Nit: rename var", "created_at": "2027-01-01T00:00:00Z",
            }])
        if req.url.path == "/repos/org/app/pulls/7/files":
            return httpx.Response(200, json=[])
        if req.url.path == "/repos/org/app":
            return httpx.Response(200, json={"default_branch": "main", "private": False, "full_name": "org/app", "html_url": ""})
        if req.url.path == "/repos/org/app/branches/main":
            return httpx.Response(200, json={"commit": {"sha": "abc123"}})
        return httpx.Response(404)

    snapshot_repo["github_client"] = GitHubClient(read_github_config(), httpx.MockTransport(handler))
    c_diff = await tools.repo_list_commits(sha="abc123", **snapshot_repo)
    assert c_diff["files"][0]["filename"] == "a.py" and "+new" in c_diff["files"][0]["patch"]

    cmp_res = await tools.repo_list_commits(compare_base="main", compare_head="feat", **snapshot_repo)
    assert cmp_res["ahead_by"] == 1 and cmp_res["files"][0]["filename"] == "b.py"

    pr_res = await tools.repo_get_pr_or_issue(number=7, **snapshot_repo)
    assert pr_res["review_comments"][0]["body"] == "Nit: rename var" and pr_res["review_comments"][0]["line"] == 12
