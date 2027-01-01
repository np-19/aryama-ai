"""Generated fixtures and regressions for Batch 6: P1-07 provenance, P2-07 cache/search parity, and P3-01 cleanup."""
import asyncio
import io
import json
import os
from pathlib import Path
import shutil
import tarfile
import time
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock
from uuid import uuid4

import httpx
import pytest

from app.services import github_snapshot, repo_inspector
from app.services.github_client import GitHubApiError, GitHubClient
from app.services.github_config import read_github_config
from app.services.github_url import fetch_github_url_async, parse_github_url
from app.tools import github_tools as tools


def _tarball(entries: list[tuple[str, bytes]]) -> bytes:
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w:gz") as tf:
        for name, data in entries:
            info = tarfile.TarInfo(f"org-app-ref/{name}")
            info.size = len(data)
            tf.addfile(info, io.BytesIO(data))
    return buf.getvalue()


def _source_db(owner="org", repo="app", branch="main", path_prefix=""):
    src = SimpleNamespace(
        id=str(uuid4()), connection_id="conn-1",
        config={"owner": owner, "repo": repo, "branch": branch, "path_prefix": path_prefix},
    )
    rows = MagicMock()
    rows.all.return_value = [src]
    return SimpleNamespace(scalars=AsyncMock(return_value=rows))


async def test_p107_ref_types_resolve_exact_commits_and_urls(tmp_path, monkeypatch):
    monkeypatch.setattr(github_snapshot, "SNAPSHOT_CACHE_DIR", tmp_path)
    monkeypatch.setattr(tools, "resolve_github_access_token", AsyncMock(return_value="tok"))
    monkeypatch.setattr(tools, "resolve_optional_user_token", AsyncMock(return_value=None))

    shas = {
        "main": "1111111111111111111111111111111111111111",
        "feature/auth": "2222222222222222222222222222222222222222",
        "v1.2.3": "3333333333333333333333333333333333333333",
        "4444444": "4444444444444444444444444444444444444444",
    }

    def handler(req: httpx.Request) -> httpx.Response:
        path = req.url.path
        if path == "/repos/org/app":
            return httpx.Response(200, json={"default_branch": "main", "private": False, "full_name": "org/app", "html_url": ""})
        if path.startswith("/repos/org/app/branches/"):
            ref = path.removeprefix("/repos/org/app/branches/").replace("%2F", "/")
            if ref in ("main", "feature/auth"):
                return httpx.Response(200, json={"commit": {"sha": shas[ref]}})
            return httpx.Response(404, json={"message": "Branch not found"})
        if path.startswith("/repos/org/app/commits/"):
            ref = path.removeprefix("/repos/org/app/commits/")
            if ref in shas:
                return httpx.Response(200, json={"sha": shas[ref]})
            return httpx.Response(404, json={"message": "Not found"})
        if path.startswith("/repos/org/app/tarball/"):
            ref = path.removeprefix("/repos/org/app/tarball/")
            return httpx.Response(200, content=_tarball([("src/app.py", f"REF = '{ref}'\n".encode())]))
        return httpx.Response(404)

    client = GitHubClient(read_github_config(), httpx.MockTransport(handler))
    for ref, expected_sha in shas.items():
        res = await tools.repo_read_file(
            path="src/app.py", db=_source_db(branch=ref), user_id=str(uuid4()), space_id=str(uuid4()), github_client=client,
        )
        assert res["commit"] == expected_sha
        assert res["url"] == f"https://github.com/org/app/blob/{expected_sha}/src/app.py#L1-L2"
        assert expected_sha in res["content"]

    # Ad-hoc slash branch URL resolves feature/auth + src/app.py
    adhoc = [{"owner": "org", "repo": "app", "branch": "feature", "kind": "blob", "path": "auth/src/app.py"}]
    slash_res = await tools.repo_read_file(path="src/app.py", adhoc_repos=adhoc, github_client=client)
    assert slash_res["commit"] == shas["feature/auth"]
    assert slash_res["url"] == f"https://github.com/org/app/blob/{shas['feature/auth']}/src/app.py#L1-L2"


async def test_p107_special_paths_percent_encoding_and_line_bounds(tmp_path, monkeypatch):
    monkeypatch.setattr(github_snapshot, "SNAPSHOT_CACHE_DIR", tmp_path)
    monkeypatch.setattr(tools, "resolve_github_access_token", AsyncMock(return_value="tok"))

    special_paths = [
        "docs/hello world.md",
        "docs/c#guide.md",
        "docs/what?.md",
        "docs/100%done.md",
        "app/[id]/page (v1).tsx",
        "docs/café.md",
    ]
    parsed = parse_github_url("https://github.com/org/app/blob/main/docs/c%23guide%20v1.md#L10-L12")
    assert parsed is not None and parsed.path == "docs/c#guide v1.md" and (parsed.line_start, parsed.line_end) == (10, 12)
    assert parse_github_url("https://github.com/org/app/blob/main/%2E%2E/secret") is None

    sha = "deadbeef1234567890"
    client = AsyncMock(spec=GitHubClient)
    client.get_repo.return_value = {"default_branch": "main", "private": False}
    client.get_branch_head_sha.return_value = sha
    client.download_tarball.return_value = _tarball(
        [(p, f"line1\nneedle_token in {p}\nline3\n".encode("utf-8")) for p in special_paths]
        + [("docs/big.txt", "\n".join(f"row {i} " + ("x" * 180) for i in range(1, 220)).encode())]
    )
    db_kwargs = dict(db=_source_db(), user_id=str(uuid4()), space_id=str(uuid4()), github_client=client)

    grep_res = await tools.repo_grep("needle_token", **db_kwargs)
    by_path = {m["path"]: m["url"] for m in grep_res["matches"]}
    assert set(by_path) == set(special_paths)
    assert by_path["docs/c#guide.md"] == f"https://github.com/org/app/blob/{sha}/docs/c%23guide.md#L2"
    assert by_path["docs/100%done.md"] == f"https://github.com/org/app/blob/{sha}/docs/100%25done.md#L2"
    assert by_path["docs/café.md"] == f"https://github.com/org/app/blob/{sha}/docs/caf%C3%A9.md#L2"

    # Out-of-bounds start_line must error, never invert #L50-L3
    oob = await tools.repo_read_file(path="docs/hello world.md", start_line=50, **db_kwargs)
    assert "error" in oob

    # MAX_READ_CHARS truncation updates end_line and #Lstart-Lend to match returned lines
    trunc = await tools.repo_read_file(path="docs/big.txt", start_line=1, end_line=220, **db_kwargs)
    assert trunc.get("truncated") is True
    assert trunc["end_line"] < 220
    assert trunc["url"].endswith(f"#L1-L{trunc['end_line']}")

    # fetch_github_url_async handles 2-segment slash branch
    async with httpx.AsyncClient(transport=httpx.MockTransport(
        lambda r: httpx.Response(200, text="a\nb\nc") if r.url.params.get("ref") == "feat/sub/topic" else httpx.Response(404)
    )) as http:
        fetched = await fetch_github_url_async("https://github.com/org/app/blob/feat/sub/topic/src/a.py#L2", client=http)
        assert fetched and "2: b" in fetched["content"]


async def test_p107_api_fallback_verifies_commit_and_handles_missing_revision():
    sha = "cafebabe1234567890"
    client = AsyncMock(spec=GitHubClient)
    client.search_code.return_value = {
        "total_count": 5,
        "incomplete_results": False,
        "items": [
            {"path": "src/exact.py"},
            {"path": "src/stale.py"},
            {"path": "src/removed.py"},
            {"path": "src/oversized.py"},
            {"path": "other/leak.py"},
        ],
    }

    async def fake_file(_owner, _repo, path, ref, **_kw):
        assert ref == sha
        if path == "src/exact.py":
            return "def a():\n    pass\n    needle_here()\n    return 1\n"
        if path == "src/stale.py":
            return "def old():\n    return 0\n"
        if path == "src/removed.py":
            raise GitHubApiError(404, "Not Found")
        if path == "src/oversized.py":
            raise GitHubApiError(413, "Too large")
        raise AssertionError(f"Out of scope path fetched: {path}")

    client.get_file_at_ref.side_effect = fake_file

    res = await repo_inspector.grep_api_files(
        client, owner="org", repo="app", branch="feature/x", commit_sha=sha,
        path_prefix="src", token="tok", query="needle_here", glob="*.py", context_lines=1, default_branch="main",
    )
    assert res["truncated"] is True
    assert res["provenance"]["partial"] is True
    assert res["provenance"]["stale_or_missing_candidates"] == 2
    assert res["provenance"]["unverified_candidates"] == ["src/oversized.py"]
    assert len(res["matches"]) == 1
    hit = res["matches"][0]
    assert hit["path"] == "src/exact.py" and hit["line"] == 3 and hit["verified"] is True
    assert hit["context_before"] == ["    pass"] and hit["context_after"] == ["    return 1"]
    assert hit["url"] == f"https://github.com/org/app/blob/{sha}/src/exact.py#L3"

    # Unsupported regex option returns structured error
    regex_err = await repo_inspector.grep_api_files(
        client, owner="org", repo="app", branch="main", commit_sha=sha, token="tok", query="a.*", is_regex=True,
    )
    assert "error" in regex_err and "is_regex" in regex_err["unsupported_options"]

    # Unestablished revision never fabricates commit-pinned URL
    unrev_read = repo_inspector._format_read_result(
        "line1\n", owner="org", repo="app", branch="main", commit_sha="", file_path="src/a.py", start_line=1, end_line=1,
    )
    assert "url" not in unrev_read and unrev_read["revision_verified"] is False
    bad_ctx = await tools._resolve_repo_context(None, None, None, None, adhoc_repos=[{"owner": "org", "repo": "app", "branch": "missing"}], github_client=client)
    client.get_repo.return_value = {"default_branch": "main", "private": False}
    client.get_branch_head_sha.return_value = ""
    bad_ctx = await tools._resolve_repo_context(None, None, None, None, adhoc_repos=[{"owner": "org", "repo": "app", "branch": "main"}], github_client=client)
    assert bad_ctx["ok"] is False


async def test_p207_ripgrep_python_parity_and_api_tree_parity(tmp_path, monkeypatch):
    files = {
        "src/shared.py": "alpha\nMATCH 1\nshared\nMATCH 2\nomega\n",
        "src/adjacent.py": "top\nMATCH A\nMATCH B\nbottom\n",
        "src/many.py": "\n".join(f"MATCH_{i}" for i in range(12)) + "\n",
        ".github/workflows/ci.yml": "name: MATCH hidden\n",
        ".gitignore": "*.ignored\n",
        "src/skip.ignored": "MATCH ignored_in_snapshot\n",
    }
    for rel, text in files.items():
        fp = tmp_path / rel
        fp.parent.mkdir(parents=True, exist_ok=True)
        fp.write_text(text, encoding="utf-8")

    sha = "0123456789abcdef"
    if shutil.which("rg"):
        for query, is_regex, case_sensitive, ctx in [
            ("MATCH", False, True, 1),
            ("MATCH_", False, True, 0),
            ("match (1|A|hidden)", True, False, 1),
        ]:
            rg_res = await repo_inspector.grep_local_files(
                tmp_path, owner="org", repo="app", branch="main", commit_sha=sha,
                query=query, is_regex=is_regex, case_sensitive=case_sensitive, context_lines=ctx,
            )
            monkeypatch.setattr("app.services.repo_inspector.shutil.which", lambda _n: None)
            py_res = await repo_inspector.grep_local_files(
                tmp_path, owner="org", repo="app", branch="main", commit_sha=sha,
                query=query, is_regex=is_regex, case_sensitive=case_sensitive, context_lines=ctx,
            )
            monkeypatch.undo()
            assert rg_res["method"] == "ripgrep" and py_res["method"] == "python_grep"
            assert rg_res["matches"] == py_res["matches"]
            assert rg_res["files_matched"] == py_res["files_matched"]
            assert rg_res["truncated"] == py_res["truncated"]

    # Shared context fixture explicitly populates context_before and context_after for both matches
    shared_only = await repo_inspector.grep_local_files(
        tmp_path, owner="org", repo="app", branch="main", commit_sha=sha, query="MATCH", path="src/shared.py", context_lines=1,
    )
    assert [m["context_before"] for m in shared_only["matches"]] == [["alpha"], ["shared"]]
    assert [m["context_after"] for m in shared_only["matches"]] == [["shared"], ["omega"]]

    # Wide repo + single-file + nonexistent-path parity between local and API list_files
    wide_entries = [(f"wide/f_{i:03d}.py", b"x = 1\n") for i in range(260)]
    wide_root = tmp_path / "wide_root"
    for rel, data in wide_entries:
        p = wide_root / rel
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_bytes(data)

    client = AsyncMock(spec=GitHubClient)
    client.get_recursive_tree.return_value = {
        "truncated": False,
        "tree": [{"type": "blob", "path": rel, "size": len(data)} for rel, data in wide_entries],
    }
    local_wide = repo_inspector.list_local_files(wide_root, repo="org/app", branch="main", commit_sha=sha, depth=3, max_entries=250)
    api_wide = await repo_inspector.list_api_files(client, owner="org", repo="app", branch="main", commit_sha=sha, depth=3, max_entries=250)
    assert local_wide["truncated"] is True and api_wide["truncated"] is True
    assert local_wide["total_matching"] == api_wide["total_matching"] == 261
    assert [e["path"] for e in local_wide["entries"]] == [e["path"] for e in api_wide["entries"]]

    local_single = repo_inspector.list_local_files(wide_root, repo="org/app", branch="main", commit_sha=sha, path="wide/f_001.py")
    api_single = await repo_inspector.list_api_files(client, owner="org", repo="app", branch="main", commit_sha=sha, path="wide/f_001.py")
    assert local_single["entries"] == api_single["entries"] == [{"path": "wide/f_001.py", "type": "blob", "size": 6}]

    local_missing = repo_inspector.list_local_files(wide_root, repo="org/app", branch="main", commit_sha=sha, path="wide/nope.py")
    api_missing = await repo_inspector.list_api_files(client, owner="org", repo="app", branch="main", commit_sha=sha, path="wide/nope.py")
    assert "error" in local_missing and "error" in api_missing


async def test_p207_metadata_eviction_recovery_concurrency_and_cap_messages(tmp_path, monkeypatch):
    # 1. Valid metadata entries never trigger os.walk during _evict_lru
    now = time.time()
    for idx, age in enumerate((200.0, 100.0, 10.0)):
        d = tmp_path / f"snap_{idx}"
        (d / "files").mkdir(parents=True)
        (d / "files" / "a.txt").write_bytes(b"x" * 100)
        (d / "meta.json").write_text(json.dumps({"version": 2, "file_count": 1, "total_bytes": 100, "repo_scope": f"r/{idx}", "commit_sha": f"s{idx}"}))
        ready = d / ".ready"
        ready.write_text("1")
        os.utime(ready, (now - age, now - age))

    monkeypatch.setattr(github_snapshot.os, "walk", lambda *_a, **_kw: (_ for _ in ()).throw(AssertionError("os.walk should not run")))
    github_snapshot._evict_lru(tmp_path, 150, keep_key="snap_2", ttl_seconds=3600)
    monkeypatch.undo()
    assert not (tmp_path / "snap_0").exists()
    assert not (tmp_path / "snap_1").exists()
    assert (tmp_path / "snap_2").exists()

    # 2. Legacy entry without meta.json recovers via bounded walk and writes meta.json
    legacy = tmp_path / "legacy_snap"
    (legacy / "files").mkdir(parents=True)
    (legacy / "files" / "b.txt").write_bytes(b"y" * 80)
    (legacy / ".ready").write_text("1")
    github_snapshot._evict_lru(tmp_path, 10_000, keep_key="legacy_snap", ttl_seconds=3600)
    assert json.loads((legacy / "meta.json").read_text())["total_bytes"] == 80

    # 3. Stale/corrupt snapshot recovers on ensure_repo_snapshot; concurrent same-commit fetches deduplicate
    tar_bytes = _tarball([("README.md", b"# Recovered\n")])
    client = AsyncMock(spec=GitHubClient)
    client.download_tarball.return_value = tar_bytes
    snap1 = await github_snapshot.ensure_repo_snapshot(client, "org", "app", "sha_rec", cache_dir=tmp_path)
    (snap1.root.parent / "meta.json").write_text("{corrupt", encoding="utf-8")
    assert github_snapshot._is_fresh(snap1.root.parent / ".ready", 3600, expected_commit_sha="sha_rec") is False
    snap2 = await github_snapshot.ensure_repo_snapshot(client, "org", "app", "sha_rec", cache_dir=tmp_path)
    assert snap2.mode == "local" and (snap2.root / "README.md").read_text() == "# Recovered\n"

    client.download_tarball.reset_mock()
    s_a, s_b = await asyncio.gather(
        github_snapshot.ensure_repo_snapshot(client, "org", "conc", "sha_c", cache_dir=tmp_path),
        github_snapshot.ensure_repo_snapshot(client, "org", "conc", "sha_c", cache_dir=tmp_path),
    )
    assert s_a.root == s_b.root and client.download_tarball.await_count == 1

    # 4. Separate download vs extraction cap messages
    dl_client = AsyncMock(spec=GitHubClient)
    dl_client.download_tarball.side_effect = GitHubApiError(413, "too large")
    dl_snap = await github_snapshot.ensure_repo_snapshot(dl_client, "org", "bigdl", "sha_dl", cache_dir=tmp_path)
    assert dl_snap.mode == "api_only" and "download" in (dl_snap.reason or "").lower()
    assert "subfolder" not in (dl_snap.reason or "").lower()

    ext_client = AsyncMock(spec=GitHubClient)
    ext_client.download_tarball.return_value = _tarball([(f"f{i}.py", b"x = 1\n") for i in range(5)])
    monkeypatch.setattr(github_snapshot.settings, "GITHUB_SNAPSHOT_MAX_FILES", 2)
    ext_snap = await github_snapshot.ensure_repo_snapshot(ext_client, "org", "bigext", "sha_ext", cache_dir=tmp_path)
    assert ext_snap.mode == "api_only" and "subfolder" in (ext_snap.reason or "").lower()


async def test_p301_retired_profile_task_noop_and_zero_app_cycles():
    import ast
    from app.workers.memory_worker import process_memory_task

    await process_memory_task("consolidate_profiles", {})

    app_root = Path(__file__).resolve().parents[1] / "app"
    graph: dict[str, set[str]] = {}
    for py_file in app_root.rglob("*.py"):
        rel = py_file.relative_to(app_root.parent).with_suffix("").as_posix().replace("/", ".")
        if rel.endswith(".__init__"):
            rel = rel[:-9]
        tree = ast.parse(py_file.read_text(encoding="utf-8"))
        deps: set[str] = set()
        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                for alias in node.names:
                    if alias.name.startswith("app."):
                        deps.add(alias.name)
            elif isinstance(node, ast.ImportFrom) and node.module and node.module.startswith("app."):
                deps.add(node.module)
        graph[rel] = deps

    visiting: set[str] = set()
    visited: set[str] = set()

    def dfs(node: str) -> None:
        if node in visited:
            return
        assert node not in visiting, f"Import cycle detected involving {node}"
        visiting.add(node)
        for dep in graph.get(node, ()):
            if dep in graph:
                dfs(dep)
        visiting.remove(node)
        visited.add(node)

    for mod in graph:
        dfs(mod)
