"""Read-only live GitHub agent tools scoped strictly to attached Space repositories."""
from typing import Any, Dict, Literal, Optional
from urllib.parse import quote
import uuid
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import SpaceSource
from app.orchestrator.registry import tool_registry
from app.services.github_client import GitHubClient, GitHubApiError
from app.services.github_search import RepositoryContext, in_scope, search
from app.services.github_config import read_github_config
from app.services.github_connections import resolve_github_access_token

GITHUB_TOOL_NAMES = frozenset({
    "github_list_tree",
    "github_search_code",
    "github_read_file",
    "github_list_commits",
    "github_get_pr_or_issue",
})


async def _resolve_space_github_repo(
    db: Optional[AsyncSession],
    user_id: Optional[str],
    space_id: Optional[str],
    repo_arg: Optional[str],
    *,
    github_client: Optional[GitHubClient] = None,
) -> Dict[str, Any]:
    if not db or not user_id or not space_id:
        return {"ok": False, "error": {"error": "GitHub tools require an active Space session."}}

    try:
        uid = uuid.UUID(str(user_id))
        sid = uuid.UUID(str(space_id))
    except ValueError:
        return {"ok": False, "error": {"error": "GitHub tools require an active Space session."}}

    rows = list((await db.scalars(
        select(SpaceSource)
        .where(
            SpaceSource.space_id == sid,
            SpaceSource.user_id == uid,
            SpaceSource.kind == "github_repo",
            SpaceSource.status != "disconnected",
        )
        .order_by(SpaceSource.created_at.desc())
    )).all())
    if not rows:
        return {"ok": False, "error": {"error": "No GitHub repositories are attached to this Space."}}

    requested = (repo_arg or "").strip().lower()
    target: Optional[SpaceSource] = None
    if not requested:
        if len(rows) == 1:
            target = rows[0]
        else:
            return {
                "ok": False,
                "error": {
                    "error": "Multiple GitHub repositories are attached to this Space. Specify the repo parameter as owner/repo.",
                    "attached_repos": [f"{(r.config or {}).get('owner')}/{(r.config or {}).get('repo')}" for r in rows],
                },
            }
    else:
        for r in rows:
            cfg = r.config or {}
            full = f"{cfg.get('owner', '')}/{cfg.get('repo', '')}".lower()
            if str(r.id) == requested or full == requested or str(cfg.get("repo", "")).lower() == requested:
                target = r
                break
        if not target:
            return {
                "ok": False,
                "error": {
                    "error": f"Repository '{repo_arg}' is not attached to this Space.",
                    "attached_repos": [f"{(r.config or {}).get('owner')}/{(r.config or {}).get('repo')}" for r in rows],
                },
            }

    cfg = target.config or {}
    owner = str(cfg.get("owner") or "")
    repo = str(cfg.get("repo") or "")
    installation_id = str(cfg["installation_id"]) if cfg.get("installation_id") else None
    gh_cfg = read_github_config()
    gh_client = github_client or GitHubClient(gh_cfg)
    token = await resolve_github_access_token(
        db,
        gh_client,
        gh_cfg,
        str(target.connection_id) if target.connection_id else None,
        str(uid),
        installation_id,
    )
    branch = str(cfg.get("branch") or "").strip()
    if not branch:
        meta = await gh_client.get_repo(owner, repo, token=token)
        branch = meta["default_branch"]

    return {
        "ok": True,
        "data": RepositoryContext(
            client=gh_client, owner=owner, repo=repo, branch=branch, token=token,
            path_prefix=str(cfg.get("path_prefix") or "").strip("/"),
        ),
    }


class GitHubSearchInput(BaseModel):
    query: str = Field(min_length=1, max_length=200, description="One literal identifier, phrase or error message.")
    repo: Optional[str] = Field(default=None, description="Attached owner/repo or source ID.")
    path: Optional[str] = Field(default=None, description="Optional repository-relative directory or file.")
    limit: int = Field(default=12, ge=1, le=30)


@tool_registry.register(
    name="github_search_code",
    workspace="staged",
    scope="github",
    description="Find code using GitHub Code Search and verify literal matches at the selected commit. Live fallback is partial. Follow up with github_list_tree and github_read_file.",
    parameters_model=GitHubSearchInput,
    timeout_seconds=60,
)
async def github_search_code(query: str, repo=None, path=None, limit=12, db=None, user_id=None,
                             space_id=None, github_client=None, **kwargs):
    if not query.strip() or len(query) > 200 or any(c in query for c in "\r\n\x00"):
        return {"error": "Use one nonempty line of up to 200 characters."}
    resolved = await _resolve_space_github_repo(db, user_id, space_id, repo, github_client=github_client)
    if not resolved["ok"]:
        return resolved["error"]
    context: RepositoryContext = resolved["data"]
    sub = (path or "").strip("/") or context.path_prefix
    if sub and not in_scope(sub, context.path_prefix):
        return {"error": "Invalid repository file path."}
    try:
        sha = await context.client.get_branch_head_sha(context.owner, context.repo, context.branch, token=context.token)
        return await search(context, sha, sub, query, min(30, max(1, limit)))
    except (GitHubApiError, ValueError) as exc:
        return {"error": str(exc)}
    except Exception:
        return {"error": "Could not search this repository. Use github_list_tree and github_read_file."}


class GitHubListTreeInput(BaseModel):
    repo: Optional[str] = Field(default=None, description="Optional owner/repo when multiple repos are attached.")
    path: Optional[str] = Field(default=None, description="Optional subdirectory path to filter.")
    max_entries: int = Field(default=120, ge=1, le=200, description="Maximum entries to return (default 120, max 200).")


@tool_registry.register(
    name="github_list_tree",
    workspace="staged",
    direct=False,
    scope="github",
    description="List files and directories in a GitHub repository attached to this Space.",
    parameters_model=GitHubListTreeInput,
    is_safe=True,
    timeout_seconds=10.0,
)
async def github_list_tree(
    repo: Optional[str] = None,
    path: Optional[str] = None,
    max_entries: int = 120,
    db: Optional[AsyncSession] = None,
    user_id: Optional[str] = None,
    space_id: Optional[str] = None,
    github_client: Optional[GitHubClient] = None,
    **kwargs,
) -> Dict[str, Any]:
    resolved = await _resolve_space_github_repo(db, user_id, space_id, repo, github_client=github_client)
    if not resolved["ok"]:
        return resolved["error"]
    context: RepositoryContext = resolved["data"]
    try:
        sha = await context.client.get_branch_head_sha(context.owner, context.repo, context.branch, token=context.token)
        tree_res = await context.client.get_recursive_tree(context.owner, context.repo, sha, token=context.token)
        sub = (path or "").strip().strip("/")
        if sub and not in_scope(sub, context.path_prefix):
            return {"error": "Invalid repository file path."}
        filter_prefix = sub or context.path_prefix
        limit = min(200, max(1, int(max_entries or 120)))
        matched = [
            e for e in tree_res["tree"]
            if not filter_prefix or e["path"] == filter_prefix or e["path"].startswith(f"{filter_prefix}/")
        ]
        return {
            "repo": f"{context.owner}/{context.repo}",
            "branch": context.branch,
            "commit_sha": sha,
            "path": filter_prefix or "/",
            "total_matching": len(matched),
            "truncated": bool(tree_res["truncated"]) or len(matched) > limit,
            "entries": [
                {"path": e["path"], "type": e["type"], **({"size": e["size"]} if "size" in e else {})}
                for e in matched[:limit]
            ],
        }
    except Exception as exc:
        return {"error": str(exc)}


class GitHubReadFileInput(BaseModel):
    repo: Optional[str] = Field(default=None, description="Optional owner/repo when multiple repos are attached.")
    path: str = Field(description="File path inside the repository.")
    start_line: int = Field(default=1, ge=1, description="1-based start line (default 1).")
    end_line: Optional[int] = Field(default=None, ge=1, description="1-based inclusive end line (up to 250 lines).")


@tool_registry.register(
    name="github_read_file",
    workspace="staged",
    scope="github",
    description="Read exact file contents (with optional line range) from a GitHub repository attached to this Space.",
    parameters_model=GitHubReadFileInput,
    is_safe=True,
    timeout_seconds=10.0,
)
async def github_read_file(
    path: str,
    repo: Optional[str] = None,
    start_line: int = 1,
    end_line: Optional[int] = None,
    db: Optional[AsyncSession] = None,
    user_id: Optional[str] = None,
    space_id: Optional[str] = None,
    github_client: Optional[GitHubClient] = None,
    **kwargs,
) -> Dict[str, Any]:
    resolved = await _resolve_space_github_repo(db, user_id, space_id, repo, github_client=github_client)
    if not resolved["ok"]:
        return resolved["error"]
    context: RepositoryContext = resolved["data"]
    file_path = (path or "").strip().lstrip("/")
    if not in_scope(file_path, context.path_prefix):
        return {"error": "Invalid repository file path."}

    try:
        raw = await context.client.get_file_at_ref(context.owner, context.repo, file_path, context.branch, token=context.token)
        lines = raw.replace("\r\n", "\n").replace("\r", "\n").split("\n")
        total_lines = len(lines)
        s_line = max(1, int(start_line or 1))
        req_end = int(end_line) if end_line is not None else s_line + 249
        e_line = min(total_lines, max(s_line, min(req_end, s_line + 249)))
        content = "\n".join(lines[s_line - 1 : e_line])
        if len(content) > 12_000:
            content = content[:12_000] + "\n... (truncated)"
        url = f"https://github.com/{context.owner}/{context.repo}/blob/{quote(context.branch, safe='')}/{file_path}#L{s_line}-L{e_line}"
        return {
            "repo": f"{context.owner}/{context.repo}",
            "branch": context.branch,
            "path": file_path,
            "start_line": s_line,
            "end_line": e_line,
            "total_lines": total_lines,
            "url": url,
            "content": content,
        }
    except Exception as exc:
        return {"error": str(exc)}


class GitHubListCommitsInput(BaseModel):
    repo: Optional[str] = Field(default=None, description="Optional owner/repo when multiple repos are attached.")
    path: Optional[str] = Field(default=None, description="Optional file or folder path to filter commits.")
    limit: int = Field(default=10, ge=1, le=20, description="Number of commits to return (default 10, max 20).")


@tool_registry.register(
    name="github_list_commits",
    workspace="staged",
    direct=False,
    scope="github",
    description="List recent commits in a GitHub repository attached to this Space.",
    parameters_model=GitHubListCommitsInput,
    is_safe=True,
    timeout_seconds=10.0,
)
async def github_list_commits(
    repo: Optional[str] = None,
    path: Optional[str] = None,
    limit: int = 10,
    db: Optional[AsyncSession] = None,
    user_id: Optional[str] = None,
    space_id: Optional[str] = None,
    github_client: Optional[GitHubClient] = None,
    **kwargs,
) -> Dict[str, Any]:
    resolved = await _resolve_space_github_repo(db, user_id, space_id, repo, github_client=github_client)
    if not resolved["ok"]:
        return resolved["error"]
    context: RepositoryContext = resolved["data"]
    clean_path = (path or "").strip().lstrip("/") or None
    if clean_path and not in_scope(clean_path, context.path_prefix):
        return {"error": "Invalid repository file path."}
    clean_path = clean_path or context.path_prefix or None
    clamped = min(20, max(1, int(limit or 10)))
    try:
        commits = await context.client.list_commits(
            context.owner, context.repo, ref=context.branch, path=clean_path, limit=clamped, token=context.token,
        )
        return {"repo": f"{context.owner}/{context.repo}", "branch": context.branch, "commits": commits}
    except Exception as exc:
        return {"error": str(exc)}


class GitHubGetPrOrIssueInput(BaseModel):
    repo: Optional[str] = Field(default=None, description="Optional owner/repo when multiple repos are attached.")
    number: Optional[int] = Field(default=None, ge=1, description="Specific issue or PR number. Omit to list recent items.")
    kind: Literal["issue", "pr", "all"] = Field(default="all", description="Filter list by issue, pr, or all.")
    state: Literal["open", "closed", "all"] = Field(default="open", description="Filter list by state (default open).")
    limit: int = Field(default=10, ge=1, le=15, description="Max items to list when number is omitted (default 10, max 15).")


@tool_registry.register(
    name="github_get_pr_or_issue",
    workspace="staged",
    direct=False,
    scope="github",
    description="List recent issues/PRs or inspect a specific issue or pull request (including changed files and diff) in an attached GitHub repo.",
    parameters_model=GitHubGetPrOrIssueInput,
    is_safe=True,
    timeout_seconds=10.0,
)
async def github_get_pr_or_issue(
    repo: Optional[str] = None,
    number: Optional[int] = None,
    kind: Literal["issue", "pr", "all"] = "all",
    state: Literal["open", "closed", "all"] = "open",
    limit: int = 10,
    db: Optional[AsyncSession] = None,
    user_id: Optional[str] = None,
    space_id: Optional[str] = None,
    github_client: Optional[GitHubClient] = None,
    **kwargs,
) -> Dict[str, Any]:
    resolved = await _resolve_space_github_repo(db, user_id, space_id, repo, github_client=github_client)
    if not resolved["ok"]:
        return resolved["error"]
    context: RepositoryContext = resolved["data"]
    try:
        if number is not None and int(number) > 0:
            item = await context.client.get_issue_or_pr(context.owner, context.repo, int(number), token=context.token)
            files = []
            if item["kind"] == "pr":
                try:
                    files = await context.client.get_pull_request_files(context.owner, context.repo, int(number), token=context.token)
                except Exception:
                    files = []
            diff_budget = 10_000
            clipped_files = []
            for f in files:
                patch = str(f.get("patch") or "")
                if len(patch) > diff_budget:
                    patch = (patch[:diff_budget] + "\n... (diff truncated)") if diff_budget > 0 else "(diff omitted)"
                diff_budget = max(0, diff_budget - len(patch))
                clipped_files.append({
                    "filename": f["filename"],
                    "status": f["status"],
                    "additions": f["additions"],
                    "deletions": f["deletions"],
                    **({"patch": patch} if patch else {}),
                })
            out = {
                "repo": f"{context.owner}/{context.repo}",
                **item,
                "body": str(item.get("body") or "")[:4000],
            }
            if item["kind"] == "pr":
                out["files"] = clipped_files
            return out

        clamped = min(15, max(1, int(limit or 10)))
        items = await context.client.list_issues_and_prs(
            context.owner, context.repo, kind=kind, state=state, limit=clamped, token=context.token,
        )
        return {
            "repo": f"{context.owner}/{context.repo}",
            "items": [
                {
                    "number": it["number"],
                    "kind": it["kind"],
                    "title": it["title"],
                    "state": it["state"],
                    "author": it["author"],
                    "updated_at": it["updated_at"],
                    "url": it["html_url"],
                }
                for it in items
            ],
        }
    except Exception as exc:
        return {"error": str(exc)}
