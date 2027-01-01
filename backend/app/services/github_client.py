"""GitHub App REST client, RS256 JWT minting, tarball streaming, and webhook verification."""
import asyncio
import base64
import hashlib
import hmac
from pathlib import Path
import re
import time
from typing import Any, Dict, List, Optional
from urllib.parse import quote, urlsplit
import httpx
import jwt

from app.services.github_config import GitHubConfig
from app.services.github_url import parse_github_repo_input  # noqa: F401 (re-exported)

_META_CACHE_TTL_S = 30.0
_MAX_CACHE_ENTRIES = 256


class GitHubApiError(Exception):
    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status = status
        self.retryable = status == 429 or status >= 500


def create_github_app_jwt(app_id: str, private_key_pem: str, now_seconds: Optional[int] = None) -> str:
    now = int(now_seconds if now_seconds is not None else time.time())
    payload = {
        "iss": app_id,
        "iat": now - 60,
        "exp": now + 540,
    }
    token = jwt.encode(payload, private_key_pem, algorithm="RS256")
    return token if isinstance(token, str) else token.decode("utf-8")


def verify_webhook_signature(raw_body: bytes, signature_header: Optional[str], secret: str) -> bool:
    if not secret or not signature_header or not signature_header.startswith("sha256="):
        return False
    expected = "sha256=" + hmac.new(secret.encode("utf-8"), raw_body, hashlib.sha256).hexdigest()
    return hmac.compare_digest(signature_header.encode("utf-8"), expected.encode("utf-8"))


class GitHubClient:
    def __init__(self, config: GitHubConfig, transport: Optional[httpx.AsyncBaseTransport] = None):
        self.config = config
        self._transport = transport
        self._installation_token_cache: Dict[str, tuple[str, float]] = {}
        self._repo_meta_cache: Dict[tuple[str, str, bool], tuple[Dict[str, Any], float]] = {}
        self._branch_sha_cache: Dict[tuple[str, str, str, bool], tuple[str, float]] = {}
        self._http_client: Optional[httpx.AsyncClient] = None
        self._http_loop_id: Optional[int] = None

    def _get_pooled_client(self, timeout: float = 20.0) -> tuple[httpx.AsyncClient, bool]:
        if self._transport is not None:
            return httpx.AsyncClient(timeout=timeout, trust_env=False, transport=self._transport), True
        loop_id = id(asyncio.get_running_loop())
        if self._http_client is None or self._http_client.is_closed or self._http_loop_id != loop_id:
            self._http_client = httpx.AsyncClient(
                timeout=timeout,
                trust_env=False,
                limits=httpx.Limits(max_connections=20, max_keepalive_connections=10),
            )
            self._http_loop_id = loop_id
        return self._http_client, False

    async def _api_request(
        self,
        path: str,
        *,
        method: str = "GET",
        token: Optional[str] = None,
        app_jwt: bool = False,
        json_body: Any = None,
        accept: str = "application/vnd.github+json",
        raw_text: bool = False,
        max_bytes: Optional[int] = None,
    ) -> Any:
        url = path if path.startswith("http") else f"{self.config.api_base_url}{path}"
        headers: Dict[str, str] = {
            "Accept": accept,
            "User-Agent": "Aryama-AI",
            "X-GitHub-Api-Version": "2022-11-28",
        }
        if app_jwt:
            headers["Authorization"] = f"Bearer {create_github_app_jwt(self.config.app_id, self.config.private_key)}"
        elif token:
            headers["Authorization"] = f"Bearer {token}"

        client, owns = self._get_pooled_client(20.0)
        try:
            if max_bytes is not None:
                async with client.stream(method, url, headers=headers, json=json_body) as res:
                    if res.status_code >= 400:
                        raise GitHubApiError(res.status_code, "Could not fetch search candidate.")
                    content = bytearray()
                    async for chunk in res.aiter_bytes():
                        if len(content) + len(chunk) > max_bytes:
                            raise GitHubApiError(413, "File exceeds search limit.")
                        content.extend(chunk)
                    return content.decode("utf-8", "replace")
            res = await client.request(method, url, headers=headers, json=json_body)
        finally:
            if owns:
                await client.aclose()

        if res.status_code >= 400:
            msg = f"GitHub API error ({res.status_code})"
            try:
                err_body = res.json()
                if isinstance(err_body, dict) and err_body.get("message"):
                    msg = str(err_body["message"])
            except Exception:
                pass
            if res.status_code == 403 and res.headers.get("x-ratelimit-remaining") == "0":
                msg = "GitHub API rate limit exceeded. Connect a GitHub account or try again later."
            raise GitHubApiError(res.status_code, msg)

        return res.text if raw_text else res.json()

    async def get_installation_token(self, installation_id: str) -> str:
        cached = self._installation_token_cache.get(installation_id)
        if cached and cached[1] > time.time() + 60:
            return cached[0]
        data = await self._api_request(
            f"/app/installations/{quote(installation_id, safe='')}/access_tokens",
            method="POST",
            app_jwt=True,
        )
        token = str(data["token"])
        expires_at = time.time() + 50 * 60
        self._installation_token_cache[installation_id] = (token, expires_at)
        return token

    async def exchange_oauth_code(self, code: str, redirect_uri: Optional[str] = None) -> Dict[str, Any]:
        body: Dict[str, Any] = {
            "client_id": self.config.client_id,
            "client_secret": self.config.client_secret,
            "code": code,
        }
        if redirect_uri:
            body["redirect_uri"] = redirect_uri
        client, owns = self._get_pooled_client(15.0)
        try:
            res = await client.post(
                f"{self.config.oauth_base_url}/login/oauth/access_token",
                headers={"Accept": "application/json", "Content-Type": "application/json", "User-Agent": "Aryama-AI"},
                json=body,
            )
        finally:
            if owns:
                await client.aclose()
        if res.status_code >= 400:
            raise GitHubApiError(res.status_code, f"GitHub OAuth token exchange failed ({res.status_code})")
        data = res.json()
        if data.get("error") or not data.get("access_token"):
            raise GitHubApiError(401, data.get("error_description") or data.get("error") or "GitHub OAuth failed.")
        return data

    async def refresh_user_token(self, refresh_token: str) -> Dict[str, Any]:
        client, owns = self._get_pooled_client(15.0)
        try:
            res = await client.post(
                f"{self.config.oauth_base_url}/login/oauth/access_token",
                headers={"Accept": "application/json", "Content-Type": "application/json", "User-Agent": "Aryama-AI"},
                json={
                    "client_id": self.config.client_id,
                    "client_secret": self.config.client_secret,
                    "grant_type": "refresh_token",
                    "refresh_token": refresh_token,
                },
            )
        finally:
            if owns:
                await client.aclose()
        if res.status_code >= 400:
            raise GitHubApiError(res.status_code, f"GitHub token refresh failed ({res.status_code})")
        data = res.json()
        if data.get("error") or not data.get("access_token"):
            raise GitHubApiError(401, data.get("error_description") or data.get("error") or "GitHub token refresh failed.")
        return data

    async def get_authenticated_user(self, user_token: str) -> Dict[str, Any]:
        return await self._api_request("/user", token=user_token)

    async def list_user_installations(self, user_token: str) -> List[Dict[str, Any]]:
        res = await self._api_request("/user/installations?per_page=100", token=user_token)
        installations = res.get("installations")
        return installations if isinstance(installations, list) else []

    async def list_installation_repos(self, user_token: str, installation_id: str) -> List[Dict[str, Any]]:
        repos: List[Dict[str, Any]] = []
        for page in range(1, 11):
            res = await self._api_request(
                f"/user/installations/{quote(installation_id, safe='')}/repositories?per_page=100&page={page}",
                token=user_token,
            )
            batch = res.get("repositories") or []
            for r in batch:
                repos.append({
                    "owner": (r.get("owner") or {}).get("login") or r["full_name"].split("/")[0],
                    "repo": r["name"],
                    "full_name": r["full_name"],
                    "private": bool(r.get("private")),
                    "default_branch": r.get("default_branch") or "main",
                    "description": r.get("description"),
                    "html_url": r["html_url"],
                })
            if len(batch) < 100:
                break
        return repos

    async def get_repo(self, owner: str, repo: str, token: Optional[str] = None) -> Dict[str, Any]:
        cache_key = (owner.lower(), repo.lower(), bool(token))
        if self._transport is None:
            cached = self._repo_meta_cache.get(cache_key)
            if cached and cached[1] > time.time():
                return dict(cached[0])
        r = await self._api_request(f"/repos/{quote(owner, safe='')}/{quote(repo, safe='')}", token=token)
        meta = {
            "owner": (r.get("owner") or {}).get("login") or owner,
            "repo": r.get("name") or repo,
            "full_name": r["full_name"],
            "private": bool(r.get("private")),
            "default_branch": r.get("default_branch") or "main",
            "description": r.get("description"),
            "html_url": r["html_url"],
        }
        if self._transport is None:
            if len(self._repo_meta_cache) >= _MAX_CACHE_ENTRIES:
                self._repo_meta_cache.clear()
            self._repo_meta_cache[cache_key] = (dict(meta), time.time() + _META_CACHE_TTL_S)
        return meta

    async def list_branches(self, owner: str, repo: str, token: Optional[str] = None) -> List[Dict[str, str]]:
        rows = await self._api_request(
            f"/repos/{quote(owner, safe='')}/{quote(repo, safe='')}/branches?per_page=100",
            token=token,
        )
        return [{"name": b["name"], "sha": (b.get("commit") or {}).get("sha") or ""} for b in rows]

    async def get_branch_head_sha(self, owner: str, repo: str, branch: str, token: Optional[str] = None) -> str:
        cache_key = (owner.lower(), repo.lower(), branch, bool(token))
        if self._transport is None:
            cached = self._branch_sha_cache.get(cache_key)
            if cached and cached[1] > time.time():
                return cached[0]
        base = f"/repos/{quote(owner, safe='')}/{quote(repo, safe='')}"
        try:
            data = await self._api_request(f"{base}/branches/{quote(branch, safe='')}", token=token)
            sha = (data.get("commit") or {}).get("sha")
        except GitHubApiError as exc:
            if exc.status not in (404, 422):
                raise
            data = await self._api_request(f"{base}/commits/{quote(branch, safe='')}", token=token)
            sha = data.get("sha")
        if not isinstance(sha, str) or not sha.strip() or any(c in sha for c in " \t\r\n/?#"):
            raise GitHubApiError(404, f"Ref '{branch}' not found in {owner}/{repo}.")
        sha_str = sha.strip()
        if self._transport is None:
            if len(self._branch_sha_cache) >= _MAX_CACHE_ENTRIES:
                self._branch_sha_cache.clear()
            self._branch_sha_cache[cache_key] = (sha_str, time.time() + _META_CACHE_TTL_S)
        return sha_str

    async def get_recursive_tree(self, owner: str, repo: str, sha: str, token: Optional[str] = None) -> Dict[str, Any]:
        data = await self._api_request(
            f"/repos/{quote(owner, safe='')}/{quote(repo, safe='')}/git/trees/{quote(sha, safe='')}?recursive=1",
            token=token,
        )
        tree = data.get("tree")
        if not isinstance(tree, list) or not isinstance(data.get("truncated"), bool):
            raise GitHubApiError(502, "GitHub returned an incomplete tree response.")
        return {"truncated": data["truncated"], "tree": tree}

    async def search_code(
        self, owner: str, repo: str, query: str, *, path: str, token: str, limit: int,
    ) -> Dict[str, Any]:
        # Keep qualifiers under server control. Verify the original literal at the selected commit.
        phrase = query.replace('"', ' ').replace('\\', ' ').strip()
        if not phrase:
            raise ValueError("No searchable terms")
        q = f'"{phrase}" in:file repo:{owner}/{repo}'
        if path and re.fullmatch(r"[a-zA-Z0-9_./-]+", path):
            q += f" path:{path}"
        data = await self._api_request(
            f"/search/code?q={quote(q, safe='')}&per_page={limit}", token=token,
        )
        if (not isinstance(data, dict) or not isinstance(data.get("items"), list)
                or not isinstance(data.get("total_count"), int)):
            raise GitHubApiError(502, "Incomplete GitHub code search response.")
        return data

    async def download_tarball(
        self,
        owner: str,
        repo: str,
        ref: str,
        *,
        token: Optional[str] = None,
        max_bytes: int = 50 * 1024 * 1024,
        dest_path: Optional[Path] = None,
    ) -> bytes:
        url = f"{self.config.api_base_url}/repos/{quote(owner, safe='')}/{quote(repo, safe='')}/tarball/{quote(ref, safe='')}"
        base_host = (urlsplit(self.config.api_base_url).hostname or "").lower()
        headers: Dict[str, str] = {
            "Accept": "application/vnd.github+json",
            "User-Agent": "Aryama-AI",
            "X-GitHub-Api-Version": "2022-11-28",
        }
        if token:
            headers["Authorization"] = f"Bearer {token}"

        client, owns = self._get_pooled_client(30.0)
        try:
            current_url = url
            current_headers = dict(headers)
            for _ in range(3):
                async with client.stream("GET", current_url, headers=current_headers, follow_redirects=False) as res:
                    if res.status_code in (301, 302, 303, 307, 308):
                        loc = res.headers.get("location") or ""
                        parsed = urlsplit(loc)
                        host = (parsed.hostname or "").lower()
                        allowed_redirect = (
                            (parsed.scheme == "https" and (host.endswith(".github.com") or host.endswith(".githubusercontent.com") or host in ("github.com", "codeload.github.com")))
                            or (base_host and host == base_host)
                        )
                        if not loc or not allowed_redirect:
                            raise GitHubApiError(502, "Unexpected tarball redirect host.")
                        if host != base_host:
                            current_headers.pop("Authorization", None)
                        current_url = loc
                        continue
                    if res.status_code >= 400:
                        msg = f"GitHub tarball error ({res.status_code})"
                        if res.status_code == 403 and res.headers.get("x-ratelimit-remaining") == "0":
                            msg = "GitHub API rate limit exceeded. Connect a GitHub account or try again later."
                        raise GitHubApiError(res.status_code, msg)
                    content_len = res.headers.get("content-length")
                    if content_len and content_len.isdigit() and int(content_len) > max_bytes:
                        raise GitHubApiError(413, "Repository archive exceeds local snapshot size limit.")
                    if dest_path is not None:
                        written = 0
                        try:
                            with dest_path.open("wb") as fh:
                                async for chunk in res.aiter_bytes():
                                    written += len(chunk)
                                    if written > max_bytes:
                                        raise GitHubApiError(413, "Repository archive exceeds local snapshot size limit.")
                                    fh.write(chunk)
                        except Exception:
                            dest_path.unlink(missing_ok=True)
                            raise
                        return b""
                    buf = bytearray()
                    async for chunk in res.aiter_bytes():
                        if len(buf) + len(chunk) > max_bytes:
                            raise GitHubApiError(413, "Repository archive exceeds local snapshot size limit.")
                        buf.extend(chunk)
                    return bytes(buf)
            raise GitHubApiError(502, "Too many redirects downloading repository archive.")
        finally:
            if owns:
                await client.aclose()

    async def get_file_at_ref(
        self, owner: str, repo: str, file_path: str, ref: str, token: Optional[str] = None,
        *, max_bytes: Optional[int] = None,
    ) -> str:
        encoded_path = "/".join(quote(seg, safe="") for seg in file_path.split("/"))
        return await self._api_request(
            f"/repos/{quote(owner, safe='')}/{quote(repo, safe='')}/contents/{encoded_path}?ref={quote(ref, safe='')}",
            token=token,
            accept="application/vnd.github.raw+json",
            raw_text=True, max_bytes=max_bytes,
        )

    async def list_issues_and_prs(
        self,
        owner: str,
        repo: str,
        *,
        state: str = "all",
        limit: int = 30,
        kind: str = "all",
        token: Optional[str] = None,
    ) -> List[Dict[str, Any]]:
        clamped = min(50, max(1, int(limit)))
        raw = await self._api_request(
            f"/repos/{quote(owner, safe='')}/{quote(repo, safe='')}/issues?state={state}&sort=updated&direction=desc&per_page={clamped}",
            token=token,
        )
        mapped = [
            {
                "number": item["number"],
                "kind": "pr" if item.get("pull_request") else "issue",
                "title": item["title"],
                "state": item["state"],
                "body": item.get("body") or "",
                "author": (item.get("user") or {}).get("login") or "unknown",
                "html_url": item["html_url"],
                "updated_at": item["updated_at"],
            }
            for item in raw
        ]
        if kind != "all":
            return [m for m in mapped if m["kind"] == kind]
        return mapped

    async def get_issue_or_pr(
        self, owner: str, repo: str, number: int, token: Optional[str] = None,
    ) -> Dict[str, Any]:
        item = await self._api_request(
            f"/repos/{quote(owner, safe='')}/{quote(repo, safe='')}/issues/{number}",
            token=token,
        )
        try:
            comments_raw = await self._api_request(
                f"/repos/{quote(owner, safe='')}/{quote(repo, safe='')}/issues/{number}/comments?per_page=10",
                token=token,
            )
        except Exception:
            comments_raw = []
        review_comments_raw: List[Dict[str, Any]] = []
        if item.get("pull_request"):
            try:
                rc = await self._api_request(
                    f"/repos/{quote(owner, safe='')}/{quote(repo, safe='')}/pulls/{number}/comments?per_page=15",
                    token=token,
                )
                if isinstance(rc, list):
                    review_comments_raw = rc
            except Exception:
                review_comments_raw = []
        return {
            "number": item["number"],
            "kind": "pr" if item.get("pull_request") else "issue",
            "title": item["title"],
            "state": item["state"],
            "body": item.get("body") or "",
            "author": (item.get("user") or {}).get("login") or "unknown",
            "html_url": item["html_url"],
            "updated_at": item["updated_at"],
            "comments": [
                {
                    "author": (c.get("user") or {}).get("login") or "unknown",
                    "body": (c.get("body") or "")[:1200],
                    "created_at": c["created_at"],
                }
                for c in comments_raw
            ],
            **({
                "review_comments": [
                    {
                        "author": (c.get("user") or {}).get("login") or "unknown",
                        "path": c.get("path") or "",
                        "line": c.get("line") or c.get("original_line"),
                        "body": (c.get("body") or "")[:800],
                        "created_at": c.get("created_at") or "",
                    }
                    for c in review_comments_raw
                ]
            } if item.get("pull_request") else {}),
        }

    async def get_pull_request_files(
        self, owner: str, repo: str, number: int, token: Optional[str] = None,
    ) -> List[Dict[str, Any]]:
        files = await self._api_request(
            f"/repos/{quote(owner, safe='')}/{quote(repo, safe='')}/pulls/{number}/files?per_page=30",
            token=token,
        )
        return [
            {
                "filename": f["filename"],
                "status": f["status"],
                "additions": f["additions"],
                "deletions": f["deletions"],
                **({"patch": f["patch"]} if f.get("patch") else {}),
            }
            for f in files
        ]

    async def list_commits(
        self,
        owner: str,
        repo: str,
        *,
        ref: Optional[str] = None,
        path: Optional[str] = None,
        limit: int = 10,
        token: Optional[str] = None,
    ) -> List[Dict[str, str]]:
        clamped = min(30, max(1, int(limit)))
        qs = f"per_page={clamped}"
        if ref:
            qs += f"&sha={quote(ref, safe='')}"
        if path:
            qs += f"&path={quote(path, safe='')}"
        rows = await self._api_request(
            f"/repos/{quote(owner, safe='')}/{quote(repo, safe='')}/commits?{qs}",
            token=token,
        )
        return [
            {
                "sha": c["sha"],
                "short_sha": c["sha"][:7],
                "message": ((c.get("commit") or {}).get("message") or "").split("\n")[0],
                "author": (c.get("author") or {}).get("login")
                or ((c.get("commit") or {}).get("author") or {}).get("name")
                or "unknown",
                "date": ((c.get("commit") or {}).get("author") or {}).get("date") or "",
                "html_url": c["html_url"],
            }
            for c in rows
        ]

    @staticmethod
    def _map_commit_summary(c: Dict[str, Any]) -> Dict[str, str]:
        return {
            "sha": c["sha"],
            "short_sha": c["sha"][:7],
            "message": ((c.get("commit") or {}).get("message") or "").split("\n")[0],
            "author": (c.get("author") or {}).get("login")
            or ((c.get("commit") or {}).get("author") or {}).get("name")
            or "unknown",
            "date": ((c.get("commit") or {}).get("author") or {}).get("date") or "",
            "html_url": c["html_url"],
        }

    @staticmethod
    def _map_diff_files(files: Any) -> List[Dict[str, Any]]:
        return [
            {
                "filename": f["filename"],
                "status": f.get("status") or "modified",
                "additions": f.get("additions", 0),
                "deletions": f.get("deletions", 0),
                **({"patch": f["patch"]} if f.get("patch") else {}),
            }
            for f in (files or [])[:30]
        ]

    async def get_commit(self, owner: str, repo: str, sha: str, *, token: Optional[str] = None) -> Dict[str, Any]:
        c = await self._api_request(
            f"/repos/{quote(owner, safe='')}/{quote(repo, safe='')}/commits/{quote(sha, safe='')}",
            token=token,
        )
        summary = self._map_commit_summary(c)
        summary["message"] = ((c.get("commit") or {}).get("message") or "")[:2000]
        return {**summary, "stats": c.get("stats") or {}, "files": self._map_diff_files(c.get("files"))}

    async def compare_commits(
        self, owner: str, repo: str, base: str, head: str, *, token: Optional[str] = None,
    ) -> Dict[str, Any]:
        data = await self._api_request(
            f"/repos/{quote(owner, safe='')}/{quote(repo, safe='')}/compare/{quote(base, safe='')}...{quote(head, safe='')}",
            token=token,
        )
        return {
            "status": data.get("status") or "",
            "ahead_by": data.get("ahead_by", 0),
            "behind_by": data.get("behind_by", 0),
            "total_commits": data.get("total_commits", 0),
            "html_url": data.get("html_url") or "",
            "commits": [self._map_commit_summary(c) for c in (data.get("commits") or [])[:20]],
            "files": self._map_diff_files(data.get("files")),
        }


_shared_clients: Dict[tuple[str, str, str, str], GitHubClient] = {}


def get_shared_github_client(config: GitHubConfig) -> GitHubClient:
    key = (config.api_base_url, config.oauth_base_url, config.app_id, config.client_id)
    client = _shared_clients.get(key)
    if client is None:
        client = GitHubClient(config)
        _shared_clients[key] = client
    return client
