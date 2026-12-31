"""Use GitHub's index for discovery and verify lines against the attached branch."""
import asyncio
from dataclasses import dataclass, field
from heapq import nsmallest
import re
from urllib.parse import quote

import httpx

from app.services.github_client import GitHubApiError, GitHubClient
from app.services.source_sync import MAX_REPO_FILE_BYTES, should_index_repo_path

MAX_CANDIDATES = 5
MAX_FALLBACK_FILES = 3
API_ERRORS = (GitHubApiError, httpx.HTTPError, ValueError, TimeoutError)


@dataclass(frozen=True)
class RepositoryContext:
    client: GitHubClient
    owner: str
    repo: str
    branch: str
    path_prefix: str
    token: str | None = field(repr=False)


def in_scope(path: str, prefix: str) -> bool:
    return (all(part not in {"", ".", ".."} for part in path.split("/"))
            and (not prefix or path == prefix or path.startswith(prefix + "/")))


def _eligible(name: str, path: str, size: int = 0) -> bool:
    return in_scope(name, path) and should_index_repo_path(name, size)


async def _candidates(data: RepositoryContext, path: str, query: str) -> tuple[list[str], bool, str | None]:
    client, owner, repo, token = data.client, data.owner, data.repo, data.token
    if not token:
        return [], True, "Code search requires a connected GitHub account."
    try:
        async with asyncio.timeout(12):
            meta = await client.get_repo(owner, repo, token=token)
            if meta["default_branch"] != data.branch:
                return [], True, "GitHub indexes only the default branch."
            result = await client.search_code(owner, repo, query, path=path, token=token, limit=MAX_CANDIDATES)
    except API_ERRORS as exc:
        status = getattr(exc, "status", None)
        return [], True, f"GitHub code search unavailable ({status})." if status else "GitHub code search unavailable."

    paths = []
    for item in result["items"][:MAX_CANDIDATES]:
        if not isinstance(item, dict):
            continue
        repository = item.get("repository") or {}
        name = item.get("path")
        if (isinstance(repository, dict) and str(repository.get("full_name")).lower() == f"{owner}/{repo}".lower()
                and isinstance(name, str) and _eligible(name, path) and name not in paths):
            paths.append(name)
    partial = (bool(result.get("incomplete_results")) or len(result["items"]) > len(paths)
               or result.get("total_count", 0) > len(paths))
    return paths, partial, None


async def _live_paths(data: RepositoryContext, sha: str, path: str, query: str, checked: set[str]) -> list[str]:
    tree = await data.client.get_recursive_tree(data.owner, data.repo, sha, token=data.token)
    terms = set(re.findall(r"\w{2,}", query.casefold()))

    def rank(name):
        lower = name.casefold()
        return (-sum(term in lower for term in terms), not lower.startswith("readme"), name.count("/"), name)

    names = (
        e["path"] for e in tree["tree"]
        if e.get("type") == "blob" and e.get("mode") != "120000" and e["path"] not in checked
        and _eligible(e["path"], path, e.get("size") or 0)
    )
    return nsmallest(MAX_FALLBACK_FILES, names, key=rank)


async def _read_candidate(repo: RepositoryContext, sha: str, name: str) -> str | None:
    try:
        async with asyncio.timeout(8):
            raw = await repo.client.get_file_at_ref(
                repo.owner, repo.repo, name, sha, token=repo.token, max_bytes=MAX_REPO_FILE_BYTES,
            )
    except API_ERRORS:
        return None
    if "\x00" in raw:
        return None
    return raw.replace("\r\n", "\n").replace("\r", "\n")


def _snippet(line: str, needle: str) -> str | None:
    folded = line.casefold()
    pos = folded.find(needle)
    if pos < 0:
        return None
    # A single source character can occupy several case-folded positions.
    if len(folded) != len(line):
        offset = 0
        for index, char in enumerate(line):
            offset += len(char.casefold())
            if offset > pos:
                pos = index
                break
    start = max(0, pos - 100)
    return line[start:start + 400]


@dataclass
class SearchBatch:
    matches: list[dict] = field(default_factory=list)
    files_searched: int = 0
    truncated: bool = False


async def _verify(repo: RepositoryContext, sha: str, paths: list[str], query: str, limit: int) -> SearchBatch:
    texts = await asyncio.gather(*(_read_candidate(repo, sha, name) for name in paths))
    batch = SearchBatch()
    needle = query.casefold()
    for name, text in zip(paths, texts):
        if text is None:
            batch.truncated = True
            continue
        batch.files_searched += 1
        for number, line in enumerate(text.split("\n"), 1):
            snippet = _snippet(line, needle)
            if snippet is None:
                continue
            if len(batch.matches) == limit:
                batch.truncated = True
                return batch
            batch.matches.append({
                "path": name, "line": number, "text": snippet,
                "url": f"https://github.com/{repo.owner}/{repo.repo}/blob/{sha}/{quote(name)}#L{number}",
            })
    return batch


def _result(repo: RepositoryContext, sha: str, batch: SearchBatch, reason: str | None) -> dict:
    result = {
        "repo": f"{repo.owner}/{repo.repo}", "branch": repo.branch, "commit": sha,
        "files_searched": batch.files_searched, "matches": batch.matches,
        "truncated": batch.truncated, "method": "live" if reason else "github_search",
    }
    if reason:
        result["fallback"] = reason
    if batch.truncated:
        result["next_step"] = "Partial results. Use github_list_tree and github_read_file to check other paths."
    return result


async def search(repo: RepositoryContext, sha: str, path: str, query: str, limit: int) -> dict:
    paths, partial, reason = await _candidates(repo, path, query)
    indexed = await _verify(repo, sha, paths, query, limit)
    if indexed.matches:
        indexed.truncated |= partial
        return _result(repo, sha, indexed, None)

    try:
        live_paths = await _live_paths(repo, sha, path, query, set(paths))
    except API_ERRORS:
        return {"error": "Live tree unavailable. Try github_read_file with a known path."}
    live = await _verify(repo, sha, live_paths, query, limit)
    live.files_searched += indexed.files_searched
    live.truncated = True
    return _result(repo, sha, live, reason or "No indexed matches verified at this commit.")
