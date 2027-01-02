"""Shared GitHub URL parser, conversation URL extractor, and direct API/raw fetcher."""
import asyncio
from dataclasses import dataclass
import re
from typing import Any, Dict, List, Literal, Optional
from urllib.parse import quote, unquote, urlsplit
import httpx
from lxml import html

MAX_REPO_FILE_BYTES = 1024 * 1024

IGNORED_DIRS = frozenset({
    "node_modules", ".git", "dist", "build", ".next", ".nuxt", "vendor",
    "__pycache__", ".venv", "venv", "coverage", ".turbo", ".cache", "target",
})

IGNORED_FILENAMES = frozenset({
    "package-lock.json", "yarn.lock", "pnpm-lock.yaml", "bun.lockb",
    "cargo.lock", "poetry.lock", "go.sum", "composer.lock", "gemfile.lock",
})

BINARY_EXTS = frozenset({
    "png", "jpg", "jpeg", "gif", "webp", "ico", "bmp", "tiff", "svg",
    "pdf", "zip", "tar", "gz", "bz2", "xz", "7z", "rar",
    "woff", "woff2", "ttf", "otf", "eot",
    "mp3", "mp4", "wav", "ogg", "webm", "mov", "avi",
    "exe", "dll", "so", "dylib", "bin", "wasm", "pyc", "class", "o", "a",
    "sqlite", "db", "DS_Store",
})


def should_index_repo_path(file_path: str, size: int = 0, path_prefix: str = "") -> bool:
    if not file_path or size > MAX_REPO_FILE_BYTES:
        return False
    clean_prefix = path_prefix.strip("/")
    if clean_prefix and file_path != clean_prefix and not file_path.startswith(f"{clean_prefix}/"):
        return False
    parts = file_path.split("/")
    for part in parts[:-1]:
        if part in IGNORED_DIRS:
            return False
    filename = parts[-1]
    if filename.lower() in IGNORED_FILENAMES:
        return False
    ext = filename.rsplit(".", 1)[-1].lower() if "." in filename else ""
    if ext and ext in BINARY_EXTS:
        return False
    return True

_OWNER_REPO_SEG_RE = re.compile(r"^[A-Za-z0-9._-]+$")
_LINE_FRAG_RE = re.compile(r"^L(\d+)(?:-L?(\d+))?$", re.IGNORECASE)
_TEXT_GITHUB_URL_RE = re.compile(
    r"https?://(?:www\.)?(?:github\.com|raw\.githubusercontent\.com)/[^\s<>()\[\]\"'`]+",
    re.IGNORECASE,
)
MAX_RAW_FETCH_BYTES, MAX_FORMATTED_CHARS, REQUEST_TIMEOUT_S = 512 * 1024, 20_000, 10.0
GitHubUrlKind = Literal["repo", "tree", "blob", "pull", "issue", "raw"]


@dataclass(frozen=True)
class ParsedGitHubUrl:
    owner: str
    repo: str
    kind: GitHubUrlKind
    ref: str = ""
    path: str = ""
    number: Optional[int] = None
    line_start: Optional[int] = None
    line_end: Optional[int] = None
    raw_url: str = ""


def _valid_owner_repo(owner: str, repo: str) -> bool:
    return owner not in (".", "..", "") and repo not in (".", "..", "") and bool(
        _OWNER_REPO_SEG_RE.match(owner) and _OWNER_REPO_SEG_RE.match(repo)
    )


def _parse_line_fragment(fragment: str) -> tuple[Optional[int], Optional[int]]:
    m = _LINE_FRAG_RE.match((fragment or "").strip())
    if not m:
        return None, None
    start = max(1, int(m.group(1)))
    return start, max(start, int(m.group(2))) if m.group(2) else start


def parse_github_url(raw: str) -> Optional[ParsedGitHubUrl]:
    """Parse a GitHub web or raw URL into structured repo, ref, path, issue/PR, and line anchors."""
    text = (raw or "").strip()
    if text.startswith(("github.com/", "www.github.com/", "raw.githubusercontent.com/")):
        text = f"https://{text}"
    try:
        parsed = urlsplit(text)
    except Exception:
        return None
    host = (parsed.hostname or "").lower()
    if parsed.scheme not in ("http", "https") or host not in ("github.com", "www.github.com", "raw.githubusercontent.com"):
        return None
    segs = [unquote(s) for s in parsed.path.split("/") if s]
    if len(segs) < 2 or any(s in (".", "..") or "/" in s or "\\" in s or "\x00" in s for s in segs):
        return None
    owner, repo = segs[0], re.sub(r"\.git$", "", segs[1], flags=re.IGNORECASE)
    if not _valid_owner_repo(owner, repo):
        return None
    l_start, l_end = _parse_line_fragment(parsed.fragment)

    if host == "raw.githubusercontent.com":
        if len(segs) < 4:
            return None
        ref, parts = (segs[4], segs[5:]) if (segs[2] == "refs" and len(segs) >= 6 and segs[3] in ("heads", "tags")) else (segs[2], segs[3:])
        if not ref or not parts or any(p in ("", ".", "..") for p in parts):
            return None
        return ParsedGitHubUrl(owner=owner, repo=repo, kind="raw", ref=ref, path="/".join(parts), line_start=l_start, line_end=l_end, raw_url=text)

    if len(segs) == 2:
        return ParsedGitHubUrl(owner=owner, repo=repo, kind="repo", raw_url=text)
    action = segs[2].lower()
    if action in ("tree", "blob") and len(segs) >= 4:
        ref, parts = segs[3], segs[4:]
        if not ref or ref in (".", "..") or any(p in ("", ".", "..") for p in parts):
            return None
        return ParsedGitHubUrl(owner=owner, repo=repo, kind="blob" if action == "blob" else "tree",
                               ref=ref, path="/".join(parts), line_start=l_start, line_end=l_end, raw_url=text)
    if action in ("pull", "issues") and len(segs) >= 4 and segs[3].isdigit() and int(segs[3]) >= 1:
        return ParsedGitHubUrl(owner=owner, repo=repo, kind="pull" if action == "pull" else "issue", number=int(segs[3]), raw_url=text)
    return ParsedGitHubUrl(owner=owner, repo=repo, kind="repo", raw_url=text)


def parse_github_repo_input(raw: str) -> Optional[Dict[str, str]]:
    """Parse 'owner/repo' or a GitHub URL for Space repo attachment."""
    text = (raw or "").strip()
    if not text:
        return None
    if "://" not in text and not text.startswith(("github.com/", "www.github.com/")):
        parts = re.sub(r"\.git$", "", text, flags=re.IGNORECASE).strip("/").split("/")
        return {"owner": parts[0], "repo": parts[1]} if len(parts) == 2 and _valid_owner_repo(parts[0], parts[1]) else None
    parsed = parse_github_url(text)
    if not parsed or parsed.kind == "raw":
        return None
    out: Dict[str, str] = {"owner": parsed.owner, "repo": parsed.repo}
    if parsed.ref:
        out["branch"] = parsed.ref
    if parsed.kind == "tree" and parsed.path:
        out["path_prefix"] = parsed.path
    return out


_KIND_PRIORITY = {"blob": 4, "raw": 4, "pull": 3, "issue": 3, "tree": 2, "repo": 1}


def extract_github_urls(text: str, *, limit: int = 4) -> List[ParsedGitHubUrl]:
    """Extract unique GitHub repositories referenced in prompt/history text."""
    by_repo: Dict[tuple[str, str], ParsedGitHubUrl] = {}
    for match in _TEXT_GITHUB_URL_RE.finditer(text or ""):
        parsed = parse_github_url(match.group(0).rstrip(".,;:!?"))
        if not parsed:
            continue
        key = (parsed.owner.lower(), parsed.repo.lower())
        prev = by_repo.get(key)
        if prev is None or _KIND_PRIORITY[parsed.kind] > _KIND_PRIORITY[prev.kind]:
            by_repo[key] = parsed
            if len(by_repo) >= limit and prev is None:
                break
    return list(by_repo.values())[:limit]


def _headers(token: Optional[str], accept: str = "application/vnd.github+json") -> Dict[str, str]:
    h = {"Accept": accept, "User-Agent": "Aryama-AI", "X-GitHub-Api-Version": "2022-11-28"}
    if token:
        h["Authorization"] = f"Bearer {token}"
    return h


async def _gh_get(client: httpx.AsyncClient, url: str, token: Optional[str], *, raw: bool = False) -> tuple[int, Any]:
    accept = "application/vnd.github.raw+json" if raw else "application/vnd.github+json"
    for tok in ([token, None] if token else [None]):
        if raw:
            async with client.stream("GET", url, headers=_headers(tok, accept)) as res:
                if res.status_code in (401, 403, 404) and tok:
                    continue
                if res.status_code >= 400:
                    return res.status_code, ""
                buf = bytearray()
                async for chunk in res.aiter_bytes():
                    buf.extend(chunk[: max(0, MAX_RAW_FETCH_BYTES - len(buf))])
                    if len(buf) >= MAX_RAW_FETCH_BYTES:
                        break
                return res.status_code, buf.decode("utf-8", errors="replace")
        res = await client.get(url, headers=_headers(tok, accept))
        if res.status_code in (401, 403, 404) and tok:
            continue
        return (res.status_code, res.json()) if res.status_code < 400 else (res.status_code, None)
    return 404, "" if raw else None


def _format_excerpt(raw_text: str, line_start: Optional[int], line_end: Optional[int]) -> str:
    lines = raw_text.replace("\r\n", "\n").replace("\r", "\n").split("\n")
    s = max(1, line_start - 15) if line_start is not None else 1
    e = min(len(lines), (max(line_end or line_start, line_start) + 40) if line_start is not None else 350)
    out = "\n".join(f"{i}: {lines[i - 1]}" for i in range(s, e + 1))[:MAX_FORMATTED_CHARS]
    return f"{out}\n\n[Showing lines {s}-{e} of {len(lines)} total lines]" if e < len(lines) else out


async def _profile_repository_pages(login: str, client: httpx.AsyncClient, warning: str) -> Dict[str, Any]:
    """Read GitHub's public repository tab when the API refuses a listing."""
    links = {}
    more = True
    for page in range(1, 5):
        try:
            response = await client.get(f"https://github.com/{login}?page={page}&tab=repositories")
            if response.status_code != 200 or not response.content.strip():
                break
            tree = html.fromstring(response.content)
        except (httpx.HTTPError, ValueError):
            break
        before = len(links)
        for anchor in tree.xpath('//a[contains(@itemprop,"codeRepository")]'):
            path = anchor.get("href", "")
            if not re.fullmatch(rf"/{re.escape(login)}/[A-Za-z0-9_.-]+", path, re.I):
                continue
            links[path] = f"https://github.com{path}"
        if len(links) == before:
            break
        more = bool(tree.xpath('//a[@rel="next"]'))
        if not more:
            break
    result = {"engine": "github-html", "title": f"{login} · GitHub", "warning": warning,
              "truncated": more}
    if not links:
        return {**result, "error": "Could not verify public repositories. Do not infer projects from search hits."}
    return {**result, "content": f"@{login} — {len(links)} public repositories found.\n" + "\n".join(links.values())}


async def fetch_github_profile(url: str, client: httpx.AsyncClient) -> Optional[Dict[str, Any]]:
    """Read a profile's public projects without using connected account credentials."""
    parsed = urlsplit(url)
    if parsed.hostname not in {"github.com", "www.github.com"} or parsed.query not in ("", "tab=repositories"):
        return None
    login = parsed.path.strip("/")
    if not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9-]{0,38}", login):
        return None
    if login.lower() in {"login", "settings", "search", "explore", "topics", "trending", "marketplace",
                         "features", "pricing", "about", "orgs", "users", "notifications", "dashboard"}:
        return None
    try:
        response = await client.get(
            f"https://api.github.com/users/{login}/repos?type=owner&sort=pushed&per_page=100",
            headers=_headers(None),
        )
        if response.status_code != 200:
            warning = f"GitHub repository listing returned HTTP {response.status_code}."
            try:
                payload = response.json()
            except ValueError:
                payload = {}
            reason = str(payload.get("message") or "")[:240] if isinstance(payload, dict) else ""
            diagnostics = {key: response.headers[key] for key in (
                "x-ratelimit-remaining", "x-ratelimit-reset", "retry-after", "x-github-request-id",
            ) if key in response.headers}
            fallback = await _profile_repository_pages(login, client, warning)
            fallback["provider_error"] = {"status": response.status_code, "reason": reason, **diagnostics}
            return fallback
        repos = response.json()
        if not isinstance(repos, list):
            return await _profile_repository_pages(login, client, "Invalid GitHub repository listing.")
    except (ValueError, httpx.HTTPError):
        return await _profile_repository_pages(login, client, "GitHub API unavailable.")
    lines = [f"@{login} — {len(repos)} public repositories, most recently pushed first (limit 100)."]
    for repo in repos:
        flags = [key for key in ("fork", "archived") if repo.get(key)]
        details = ", ".join([repo.get("language") or "unknown language",
                             f"{repo.get('stargazers_count', 0)} stars", *flags])
        lines.append(f"{repo['html_url']} ({details}) {(repo.get('description') or '')[:150]}")
    content = "\n".join(lines)
    return {
        "engine": "github-api", "title": f"{login} · GitHub",
        "content": content[:MAX_FORMATTED_CHARS],
        "truncated": len(content) > MAX_FORMATTED_CHARS or len(repos) == 100,
    }


async def fetch_github_url_async(
    url: str, *, client: Optional[httpx.AsyncClient] = None, token: Optional[str] = None,
) -> Optional[Dict[str, Any]]:
    """Fetch a GitHub file, tree, repo, issue, or PR URL via GitHub REST API."""
    parsed = parse_github_url(url)
    if not parsed:
        return None
    owns = client is None
    http = client or httpx.AsyncClient(timeout=REQUEST_TIMEOUT_S, trust_env=False)
    base = f"https://api.github.com/repos/{quote(parsed.owner, safe='')}/{quote(parsed.repo, safe='')}"
    try:
        if parsed.kind in ("blob", "raw"):
            cands = [(parsed.ref, parsed.path)]
            if parsed.kind == "blob" and "/" in parsed.path:
                parts = parsed.path.split("/")
                for split_idx in range(1, min(3, len(parts))):
                    cands.append((f"{parsed.ref}/{'/'.join(parts[:split_idx])}", "/".join(parts[split_idx:])))
            status = 404
            for ref, fpath in cands:
                ep = "/".join(quote(s, safe="") for s in fpath.split("/"))
                status, raw_text = await _gh_get(http, f"{base}/contents/{ep}?ref={quote(ref, safe='')}", token, raw=True)
                if status == 200:
                    return {"url": url, "title": f"{parsed.owner}/{parsed.repo}: {fpath}",
                            "content": _format_excerpt(raw_text, parsed.line_start, parsed.line_end), "engine": "github-api"}
            return {"url": url, "error": f"GitHub returned HTTP {status} for {parsed.owner}/{parsed.repo}/{parsed.path}."}

        if parsed.kind in ("issue", "pull") and parsed.number:
            status, item = await _gh_get(http, f"{base}/issues/{parsed.number}", token)
            if status != 200 or not isinstance(item, dict):
                return {"url": url, "error": f"GitHub returned HTTP {status} for #{parsed.number}."}
            _, comments = await _gh_get(http, f"{base}/issues/{parsed.number}/comments?per_page=8", token)
            _, pr_files = await _gh_get(http, f"{base}/pulls/{parsed.number}/files?per_page=25", token) if item.get("pull_request") else (200, [])
            parts = [f"# {'Pull Request' if item.get('pull_request') else 'Issue'} #{parsed.number}: {item.get('title') or ''}",
                     f"Repo: {parsed.owner}/{parsed.repo} | State: {item.get('state')} | Author: @{(item.get('user') or {}).get('login') or 'unknown'}"]
            if item.get("body"):
                parts.append("\n## Description\n" + str(item["body"])[:5000])
            if isinstance(pr_files, list) and pr_files:
                files_txt = [f"- `{f.get('filename')}` ({f.get('status')}: +{f.get('additions', 0)}/-{f.get('deletions', 0)})"
                             + (f"\n```diff\n{str(f['patch'])[:2000]}\n```" if f.get("patch") else "") for f in pr_files[:20]]
                parts.append("\n## Changed Files\n" + "\n".join(files_txt))
            if isinstance(comments, list) and comments:
                parts.append("\n## Recent Comments\n" + "\n".join(
                    f"- **@{(c.get('user') or {}).get('login') or 'unknown'}**: {str(c.get('body') or '')[:800]}" for c in comments[:8]))
            return {"url": url, "title": f"{parsed.owner}/{parsed.repo} #{parsed.number}: {item.get('title', '')}",
                    "content": "\n".join(parts)[:MAX_FORMATTED_CHARS], "engine": "github-api"}

        status, meta = await _gh_get(http, base, token)
        if status != 200 or not isinstance(meta, dict):
            return {"url": url, "error": f"GitHub returned HTTP {status} for {parsed.owner}/{parsed.repo}."}
        ref = parsed.ref or str(meta.get("default_branch") or "main")
        edir = "/".join(quote(s, safe="") for s in parsed.path.split("/") if s)
        _, entries = await _gh_get(http, f"{base}/contents/{edir}?ref={quote(ref, safe='')}" if edir else f"{base}/contents?ref={quote(ref, safe='')}", token)
        _, readme = (200, "") if edir else await _gh_get(http, f"{base}/readme?ref={quote(ref, safe='')}", token, raw=True)
        parts = [f"# {meta.get('full_name') or f'{parsed.owner}/{parsed.repo}'}", f"Default branch: {meta.get('default_branch') or 'main'}"]
        if meta.get("description"):
            parts.append(f"Description: {meta['description']}")
        if isinstance(entries, list) and entries:
            items = sorted((e["name"] + ("/" if e.get("type") == "dir" else "")) for e in entries if isinstance(e, dict) and e.get("name"))[:60]
            parts.append(f"\n## Files in `{parsed.path or 'root'}`\n" + "\n".join(f"- {n}" for n in items))
        if readme:
            parts.append("\n## README\n" + str(readme).strip())
        return {"url": url, "title": f"{parsed.owner}/{parsed.repo}{f'/{parsed.path}' if parsed.path else ''}",
                "content": "\n".join(parts)[:16_000], "engine": "github-api"}
    except Exception as exc:
        return {"url": url, "error": f"GitHub fetch failed: {exc}"}
    finally:
        if owns:
            await http.aclose()


def fetch_github_url_sync(url: str, *, token: Optional[str] = None) -> Optional[Dict[str, Any]]:
    if not parse_github_url(url):
        return None
    return asyncio.run(fetch_github_url_async(url, token=token))
