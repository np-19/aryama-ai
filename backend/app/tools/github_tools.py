"""Read-only repository tools scoped to attached Space repos and ad-hoc public GitHub URLs."""
from dataclasses import dataclass, field
from typing import Any, Dict, List, Literal, Optional
import uuid

from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import SpaceSource
from app.orchestrator.registry import tool_registry
from app.services.github_client import GitHubApiError, GitHubClient, get_shared_github_client
from app.services.github_config import read_github_config
from app.services.github_connections import resolve_github_access_token, resolve_optional_user_token
from app.services.github_snapshot import RepoSnapshot, ensure_repo_snapshot
from app.services.github_url import parse_github_repo_input
from app.services.repo_inspector import (
    grep_api_files, grep_local_files, in_scope, list_api_files, list_local_files, read_api_file, read_local_file,
)

GITHUB_TOOL_NAMES = frozenset({"repo_list_files", "repo_grep", "repo_read_file", "repo_list_commits", "repo_get_pr_or_issue"})


@dataclass(frozen=True)
class RepoContext:
    client: GitHubClient
    owner: str
    repo: str
    branch: str
    commit_sha: str
    path_prefix: str
    token: Optional[str] = field(repr=False)
    default_branch: str = ""


async def _fetch_meta_and_sha(
    gh_client: GitHubClient, owner: str, repo: str, branch: str, token: Optional[str], *, allow_unauth_fallback: bool,
) -> tuple[Dict[str, Any], str, Optional[str]]:
    try:
        meta = await gh_client.get_repo(owner, repo, token=token)
        sha = await gh_client.get_branch_head_sha(owner, repo, branch or meta["default_branch"], token=token)
        return meta, sha, token
    except GitHubApiError as exc:
        if allow_unauth_fallback and token and exc.status in (401, 403, 404):
            meta = await gh_client.get_repo(owner, repo, token=None)
            sha = await gh_client.get_branch_head_sha(owner, repo, branch or meta["default_branch"], token=None)
            return meta, sha, None
        raise


def _match_adhoc(adhoc_repos: List[Dict[str, Any]], requested: str) -> Optional[Dict[str, Any]]:
    if not requested:
        return adhoc_repos[0] if len(adhoc_repos) == 1 else None
    parsed = parse_github_repo_input(requested)
    norm = f"{parsed['owner']}/{parsed['repo']}".lower() if parsed else requested
    return next((e for e in adhoc_repos if norm in (f"{e.get('owner', '')}/{e.get('repo', '')}".lower(), str(e.get("repo", "")).lower())), None)


async def _resolve_repo_context(
    db: Optional[AsyncSession], user_id: Optional[str], space_id: Optional[str], repo_arg: Optional[str],
    *, adhoc_repos: Optional[List[Dict[str, Any]]] = None, github_client: Optional[GitHubClient] = None,
) -> Dict[str, Any]:
    adhoc_list = list(adhoc_repos or [])
    rows: List[SpaceSource] = []
    if db and user_id and space_id:
        try:
            uid, sid = uuid.UUID(str(user_id)), uuid.UUID(str(space_id))
            rows = list((await db.scalars(
                select(SpaceSource).where(
                    SpaceSource.space_id == sid, SpaceSource.user_id == uid,
                    SpaceSource.kind == "github_repo", SpaceSource.status != "disconnected",
                ).order_by(SpaceSource.created_at.desc())
            )).all())
        except ValueError:
            pass

    if not rows and not adhoc_list:
        return {"ok": False, "error": {"error": "No GitHub repositories are attached or referenced in this chat."}}

    requested = (repo_arg or "").strip().lower()
    available = [f"{(r.config or {}).get('owner')}/{(r.config or {}).get('repo')}" for r in rows] + [
        f"{a.get('owner')}/{a.get('repo')}" for a in adhoc_list
    ]
    target_source = next((
        r for r in rows if requested and requested in (
            str(r.id).lower(),
            f"{(r.config or {}).get('owner', '')}/{(r.config or {}).get('repo', '')}".lower(),
            str((r.config or {}).get("repo", "")).lower(),
        )
    ), rows[0] if (not requested and len(rows) == 1 and not adhoc_list) else None)
    target_adhoc = None if target_source is not None else (
        _match_adhoc(adhoc_list, requested) if (requested or (not rows and len(adhoc_list) == 1)) else None
    )

    if target_source is None and target_adhoc is None:
        msg = f"Repository '{repo_arg}' is not attached to this Space or referenced in this chat." if requested else "Multiple GitHub repositories are available. Specify repo as owner/repo."
        return {"ok": False, "error": {"error": msg, "available_repos": available}}

    gh_cfg = read_github_config()
    gh_client = github_client or get_shared_github_client(gh_cfg)
    is_adhoc = target_source is None
    cfg = (target_source.config or {}) if target_source is not None else target_adhoc
    owner, repo = str(cfg.get("owner") or ""), str(cfg.get("repo") or "")
    branch, path_prefix = str(cfg.get("branch") or "").strip(), str(cfg.get("path_prefix") or "").strip("/")

    if target_source is not None and target_source.connection_id:
        inst_id = str(cfg["installation_id"]) if cfg.get("installation_id") else None
        token = await resolve_github_access_token(db, gh_client, gh_cfg, str(target_source.connection_id), str(user_id), inst_id)
        allow_unauth = False
    else:
        token = await resolve_optional_user_token(db, gh_client, gh_cfg, str(user_id) if user_id else None)
        allow_unauth = True

    try:
        meta, sha, effective_token = await _fetch_meta_and_sha(gh_client, owner, repo, branch, token, allow_unauth_fallback=allow_unauth)
    except GitHubApiError as exc:
        if not (is_adhoc and branch and exc.status in (404, 422)):
            return {"ok": False, "error": {"error": str(exc)}}
        raw_path = str(cfg.get("path") or "").strip("/")
        parts = raw_path.split("/") if "/" in raw_path else []
        resolved_slash = None
        for split_idx in range(1, min(3, len(parts))):
            cand_branch = f"{branch}/{'/'.join(parts[:split_idx])}"
            try:
                resolved_slash = (await _fetch_meta_and_sha(gh_client, owner, repo, cand_branch, token, allow_unauth_fallback=allow_unauth), cand_branch, "/".join(parts[split_idx:]))
                break
            except GitHubApiError as sub_exc:
                if sub_exc.status not in (404, 422):
                    return {"ok": False, "error": {"error": str(sub_exc)}}
        if resolved_slash is None:
            return {"ok": False, "error": {"error": str(exc)}}
        (meta, sha, effective_token), branch, rest_path = resolved_slash
        if cfg.get("kind") == "tree":
            path_prefix = rest_path
    except Exception as exc:
        return {"ok": False, "error": {"error": str(exc)}}

    if not isinstance(sha, str) or not sha.strip():
        return {"ok": False, "error": {"error": f"Could not resolve commit revision for '{owner}/{repo}'."}}

    if is_adhoc and meta.get("private"):
        return {"ok": False, "error": {"error": f"Repository '{owner}/{repo}' is private. Attach it to a Space via Connected GitHub to inspect it."}}

    default_branch = str(meta.get("default_branch") or "")
    return {"ok": True, "data": RepoContext(
        client=gh_client, owner=owner, repo=repo, branch=branch or default_branch,
        commit_sha=sha.strip(), path_prefix=path_prefix, token=effective_token, default_branch=default_branch,
    )}


async def _prepare_snapshot(
    db: Optional[AsyncSession], user_id: Optional[str], space_id: Optional[str], repo: Optional[str],
    adhoc_repos: Optional[List[Dict[str, Any]]], github_client: Optional[GitHubClient],
) -> tuple[Optional[RepoContext], Optional[RepoSnapshot], Optional[Dict[str, Any]]]:
    resolved = await _resolve_repo_context(db, user_id, space_id, repo, adhoc_repos=adhoc_repos, github_client=github_client)
    if not resolved["ok"]:
        return None, None, resolved["error"]
    ctx: RepoContext = resolved["data"]
    snap = await ensure_repo_snapshot(ctx.client, ctx.owner, ctx.repo, ctx.commit_sha, path_prefix=ctx.path_prefix, token=ctx.token)
    return ctx, snap, None


class RepoListFilesInput(BaseModel):
    repo: Optional[str] = Field(default=None, description="owner/repo or source ID when multiple repos are available.")
    path: Optional[str] = Field(default=None, description="Optional subdirectory path to inspect.")
    depth: int = Field(default=2, ge=1, le=6, description="Directory depth when glob is omitted (default 2, max 6).")
    glob: Optional[str] = Field(default=None, description="Optional glob pattern such as '*auth*' or '**/*.tsx'.")
    max_entries: int = Field(default=150, ge=1, le=250, description="Maximum entries to return (default 150, max 250).")


@tool_registry.register(
    name="repo_list_files", workspace="staged", scope="github", is_safe=True, timeout_seconds=30.0,
    description="List directories and files in a repository (supports depth and glob filtering).",
    parameters_model=RepoListFilesInput,
)
async def repo_list_files(
    repo: Optional[str] = None, path: Optional[str] = None, depth: int = 2, glob: Optional[str] = None, max_entries: int = 150,
    db: Optional[AsyncSession] = None, user_id: Optional[str] = None, space_id: Optional[str] = None,
    adhoc_repos: Optional[List[Dict[str, Any]]] = None, github_client: Optional[GitHubClient] = None, **kwargs,
) -> Dict[str, Any]:
    try:
        ctx, snap, err = await _prepare_snapshot(db, user_id, space_id, repo, adhoc_repos, github_client)
        if err:
            return err
        if snap.mode == "local" and snap.root is not None:
            return list_local_files(snap.root, repo=f"{ctx.owner}/{ctx.repo}", branch=ctx.branch, commit_sha=snap.commit_sha,
                                    path_prefix=ctx.path_prefix, path=path or "", depth=depth, glob=glob, max_entries=max_entries)
        return await list_api_files(ctx.client, owner=ctx.owner, repo=ctx.repo, branch=ctx.branch, commit_sha=snap.commit_sha,
                                    path_prefix=ctx.path_prefix, token=ctx.token, path=path or "", depth=depth, glob=glob, max_entries=max_entries)
    except Exception as exc:
        return {"error": str(exc)}


class RepoGrepInput(BaseModel):
    query: str = Field(min_length=1, max_length=200, description="Literal text or regex pattern to search for.")
    repo: Optional[str] = Field(default=None, description="owner/repo or source ID when multiple repos are available.")
    path: Optional[str] = Field(default=None, description="Optional subdirectory or file path to restrict search.")
    glob: Optional[str] = Field(default=None, description="Optional file glob filter (e.g. '*.py', 'src/**/*.ts').")
    is_regex: bool = Field(default=False, description="Treat query as a regular expression instead of literal text.")
    case_sensitive: bool = Field(default=False, description="Case-sensitive match (default false).")
    context_lines: int = Field(default=1, ge=0, le=3, description="Lines of context before and after each match.")
    limit: int = Field(default=30, ge=1, le=60, description="Maximum matches to return (default 30, max 60).")


@tool_registry.register(
    name="repo_grep", workspace="staged", scope="github", is_safe=True, timeout_seconds=30.0,
    description="Search repository source code using ripgrep (literal or regex, glob/path filters, context lines, exact commit URLs).",
    parameters_model=RepoGrepInput,
)
async def repo_grep(
    query: str, repo: Optional[str] = None, path: Optional[str] = None, glob: Optional[str] = None,
    is_regex: bool = False, case_sensitive: bool = False, context_lines: int = 1, limit: int = 30,
    db: Optional[AsyncSession] = None, user_id: Optional[str] = None, space_id: Optional[str] = None,
    adhoc_repos: Optional[List[Dict[str, Any]]] = None, github_client: Optional[GitHubClient] = None, **kwargs,
) -> Dict[str, Any]:
    if not query.strip() or len(query) > 200 or any(c in query for c in "\r\n\x00"):
        return {"error": "Use one nonempty line of up to 200 characters."}
    try:
        ctx, snap, err = await _prepare_snapshot(db, user_id, space_id, repo, adhoc_repos, github_client)
        if err:
            return err
        if snap.mode == "local" and snap.root is not None:
            return await grep_local_files(snap.root, owner=ctx.owner, repo=ctx.repo, branch=ctx.branch, commit_sha=snap.commit_sha,
                                          path_prefix=ctx.path_prefix, query=query, path=path or "", glob=glob, is_regex=is_regex,
                                          case_sensitive=case_sensitive, context_lines=context_lines, limit=limit)
        return await grep_api_files(ctx.client, owner=ctx.owner, repo=ctx.repo, branch=ctx.branch, commit_sha=snap.commit_sha,
                                    path_prefix=ctx.path_prefix, token=ctx.token, query=query, path=path or "", glob=glob,
                                    is_regex=is_regex, case_sensitive=case_sensitive, context_lines=context_lines,
                                    limit=limit, reason=snap.reason, default_branch=ctx.default_branch)
    except Exception as exc:
        return {"error": str(exc)}


class RepoReadFileInput(BaseModel):
    path: str = Field(description="Repository-relative file path to read.")
    repo: Optional[str] = Field(default=None, description="owner/repo or source ID when multiple repos are available.")
    start_line: int = Field(default=1, ge=1, description="1-based start line (default 1).")
    end_line: Optional[int] = Field(default=None, ge=1, description="1-based inclusive end line (up to 400 lines).")


@tool_registry.register(
    name="repo_read_file", workspace="staged", scope="github", is_safe=True, timeout_seconds=30.0,
    description="Read line-numbered file contents (up to 400 lines) from a repository.",
    parameters_model=RepoReadFileInput,
)
async def repo_read_file(
    path: str, repo: Optional[str] = None, start_line: int = 1, end_line: Optional[int] = None,
    db: Optional[AsyncSession] = None, user_id: Optional[str] = None, space_id: Optional[str] = None,
    adhoc_repos: Optional[List[Dict[str, Any]]] = None, github_client: Optional[GitHubClient] = None, **kwargs,
) -> Dict[str, Any]:
    try:
        ctx, snap, err = await _prepare_snapshot(db, user_id, space_id, repo, adhoc_repos, github_client)
        if err:
            return err
        if snap.mode == "local" and snap.root is not None:
            res = read_local_file(snap.root, owner=ctx.owner, repo=ctx.repo, branch=ctx.branch, commit_sha=snap.commit_sha,
                                  path_prefix=ctx.path_prefix, path=path, start_line=start_line, end_line=end_line)
            if "error" not in res or "not found" not in res["error"].lower():
                return res
        return await read_api_file(ctx.client, owner=ctx.owner, repo=ctx.repo, branch=ctx.branch, commit_sha=snap.commit_sha,
                                   path_prefix=ctx.path_prefix, token=ctx.token, path=path, start_line=start_line, end_line=end_line)
    except Exception as exc:
        return {"error": str(exc)}


def _clip_files_diff(files: List[Dict[str, Any]], budget: int = 10_000) -> List[Dict[str, Any]]:
    clipped: List[Dict[str, Any]] = []
    for f in files:
        patch = str(f.get("patch") or "")
        if len(patch) > budget:
            patch = (patch[:budget] + "\n... (diff truncated)") if budget > 0 else "(diff omitted)"
        budget = max(0, budget - len(patch))
        clipped.append({"filename": f["filename"], "status": f["status"], "additions": f["additions"],
                        "deletions": f["deletions"], **({"patch": patch} if patch else {})})
    return clipped


class RepoListCommitsInput(BaseModel):
    repo: Optional[str] = Field(default=None, description="owner/repo or source ID when multiple repos are available.")
    path: Optional[str] = Field(default=None, description="Optional file or folder path to filter commits.")
    sha: Optional[str] = Field(default=None, description="Specific commit SHA to inspect its full message and diff (like git show).")
    compare_base: Optional[str] = Field(default=None, description="Base branch, tag, or SHA to compare from.")
    compare_head: Optional[str] = Field(default=None, description="Head branch, tag, or SHA to compare to (defaults to current branch).")
    limit: int = Field(default=10, ge=1, le=20, description="Number of commits to return (default 10, max 20).")


@tool_registry.register(
    name="repo_list_commits", workspace="staged", scope="github", is_safe=True, timeout_seconds=15.0,
    description="List recent commits, inspect a commit diff (sha), or compare two branches/commits (compare_base/compare_head).",
    parameters_model=RepoListCommitsInput,
)
async def repo_list_commits(
    repo: Optional[str] = None, path: Optional[str] = None, sha: Optional[str] = None,
    compare_base: Optional[str] = None, compare_head: Optional[str] = None, limit: int = 10,
    db: Optional[AsyncSession] = None, user_id: Optional[str] = None, space_id: Optional[str] = None,
    adhoc_repos: Optional[List[Dict[str, Any]]] = None, github_client: Optional[GitHubClient] = None, **kwargs,
) -> Dict[str, Any]:
    resolved = await _resolve_repo_context(db, user_id, space_id, repo, adhoc_repos=adhoc_repos, github_client=github_client)
    if not resolved["ok"]:
        return resolved["error"]
    ctx: RepoContext = resolved["data"]
    try:
        if sha and sha.strip():
            commit = await ctx.client.get_commit(ctx.owner, ctx.repo, sha.strip(), token=ctx.token)
            return {"repo": f"{ctx.owner}/{ctx.repo}", **{k: v for k, v in commit.items() if k != "files"},
                    "files": _clip_files_diff(commit.get("files") or [])}
        if compare_base and compare_base.strip():
            cmp_res = await ctx.client.compare_commits(
                ctx.owner, ctx.repo, compare_base.strip(), (compare_head or "").strip() or ctx.branch, token=ctx.token,
            )
            return {"repo": f"{ctx.owner}/{ctx.repo}", **{k: v for k, v in cmp_res.items() if k != "files"},
                    "files": _clip_files_diff(cmp_res.get("files") or [])}
        clean_path = (path or "").strip().lstrip("/") or None
        if clean_path and not in_scope(clean_path, ctx.path_prefix):
            return {"error": "Invalid repository file path."}
        commits = await ctx.client.list_commits(
            ctx.owner, ctx.repo, ref=ctx.branch, path=clean_path or ctx.path_prefix or None,
            limit=min(20, max(1, int(limit or 10))), token=ctx.token,
        )
        return {"repo": f"{ctx.owner}/{ctx.repo}", "branch": ctx.branch, "commits": commits}
    except Exception as exc:
        return {"error": str(exc)}


class RepoGetPrOrIssueInput(BaseModel):
    repo: Optional[str] = Field(default=None, description="owner/repo or source ID when multiple repos are available.")
    number: Optional[int] = Field(default=None, ge=1, description="Specific issue or PR number. Omit to list recent items.")
    kind: Literal["issue", "pr", "all"] = Field(default="all", description="Filter list by issue, pr, or all.")
    state: Literal["open", "closed", "all"] = Field(default="open", description="Filter list by state (default open).")
    limit: int = Field(default=10, ge=1, le=15, description="Max items to list when number is omitted (default 10, max 15).")


@tool_registry.register(
    name="repo_get_pr_or_issue", workspace="staged", scope="github", is_safe=True, timeout_seconds=15.0,
    description="List recent issues/PRs or inspect a specific issue or pull request (including changed files and diff).",
    parameters_model=RepoGetPrOrIssueInput,
)
async def repo_get_pr_or_issue(
    repo: Optional[str] = None, number: Optional[int] = None, kind: Literal["issue", "pr", "all"] = "all",
    state: Literal["open", "closed", "all"] = "open", limit: int = 10,
    db: Optional[AsyncSession] = None, user_id: Optional[str] = None, space_id: Optional[str] = None,
    adhoc_repos: Optional[List[Dict[str, Any]]] = None, github_client: Optional[GitHubClient] = None, **kwargs,
) -> Dict[str, Any]:
    resolved = await _resolve_repo_context(db, user_id, space_id, repo, adhoc_repos=adhoc_repos, github_client=github_client)
    if not resolved["ok"]:
        return resolved["error"]
    ctx: RepoContext = resolved["data"]
    try:
        if number is not None and int(number) > 0:
            item = await ctx.client.get_issue_or_pr(ctx.owner, ctx.repo, int(number), token=ctx.token)
            files = await ctx.client.get_pull_request_files(ctx.owner, ctx.repo, int(number), token=ctx.token) if item["kind"] == "pr" else []
            out = {"repo": f"{ctx.owner}/{ctx.repo}", **item, "body": str(item.get("body") or "")[:4000]}
            if item["kind"] == "pr":
                out["files"] = _clip_files_diff(files)
            return out
        items = await ctx.client.list_issues_and_prs(
            ctx.owner, ctx.repo, kind=kind, state=state, limit=min(15, max(1, int(limit or 10))), token=ctx.token,
        )
        return {"repo": f"{ctx.owner}/{ctx.repo}", "items": [
            {"number": it["number"], "kind": it["kind"], "title": it["title"], "state": it["state"],
             "author": it["author"], "updated_at": it["updated_at"], "url": it["html_url"]} for it in items
        ]}
    except Exception as exc:
        return {"error": str(exc)}
