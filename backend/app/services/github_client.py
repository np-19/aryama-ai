"""GitHub App REST client, repo URL parser, RS256 JWT minting, and webhook signature verification."""
import base64
import hashlib
import hmac
import re
import time
from typing import Any, Dict, List, Optional
from urllib.parse import quote, urlsplit
import httpx
import jwt

from app.services.github_config import GitHubConfig

_OWNER_REPO_SEG_RE = re.compile(r"^[A-Za-z0-9._-]+$")


class GitHubApiError(Exception):
    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status = status
        self.retryable = status == 429 or status >= 500


def parse_github_repo_input(raw: str) -> Optional[Dict[str, str]]:
    text = (raw or "").strip()
    if not text:
        return None

    if "://" not in text and not text.startswith("github.com/"):
        clean = re.sub(r"\.git$", "", text, flags=re.IGNORECASE).strip("/")
        parts = clean.split("/")
        if len(parts) != 2:
            return None
        owner, repo = parts
        if not _OWNER_REPO_SEG_RE.match(owner) or not _OWNER_REPO_SEG_RE.match(repo):
            return None
        if owner in (".", "..") or repo in (".", ".."):
            return None
        return {"owner": owner, "repo": repo}

    try:
        parsed = urlsplit(f"https://{text}" if text.startswith("github.com/") else text)
    except Exception:
        return None

    if parsed.scheme not in ("http", "https"):
        return None
    host = (parsed.hostname or "").lower()
    if host not in ("github.com", "www.github.com"):
        return None

    segments = [seg for seg in parsed.path.split("/") if seg]
    if len(segments) < 2:
        return None
    owner = segments[0]
    repo = re.sub(r"\.git$", "", segments[1], flags=re.IGNORECASE)
    if not _OWNER_REPO_SEG_RE.match(owner) or not _OWNER_REPO_SEG_RE.match(repo):
        return None
    if owner in (".", "..") or repo in (".", ".."):
        return None

    out: Dict[str, str] = {"owner": owner, "repo": repo}
    if len(segments) >= 4 and segments[2] == "tree":
        out["branch"] = segments[3]
        if len(segments) > 4:
            out["path_prefix"] = "/".join(segments[4:])
    return out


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

    def _client(self, timeout: float = 20.0) -> httpx.AsyncClient:
        kwargs: Dict[str, Any] = {
            "timeout": timeout,
            "trust_env": False,
        }
        if self._transport is not None:
            kwargs["transport"] = self._transport
        return httpx.AsyncClient(**kwargs)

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

        async with self._client(20.0) as client:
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
        async with self._client(15.0) as client:
            res = await client.post(
                f"{self.config.oauth_base_url}/login/oauth/access_token",
                headers={"Accept": "application/json", "Content-Type": "application/json", "User-Agent": "Aryama-AI"},
                json=body,
            )
        if res.status_code >= 400:
            raise GitHubApiError(res.status_code, f"GitHub OAuth token exchange failed ({res.status_code})")
        data = res.json()
        if data.get("error") or not data.get("access_token"):
            raise GitHubApiError(401, data.get("error_description") or data.get("error") or "GitHub OAuth failed.")
        return data

    async def refresh_user_token(self, refresh_token: str) -> Dict[str, Any]:
        async with self._client(15.0) as client:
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
        res = await self._api_request(
            f"/user/installations/{quote(installation_id, safe='')}/repositories?per_page=100",
            token=user_token,
        )
        return [
            {
                "owner": (r.get("owner") or {}).get("login") or r["full_name"].split("/")[0],
                "repo": r["name"],
                "full_name": r["full_name"],
                "private": bool(r.get("private")),
                "default_branch": r.get("default_branch") or "main",
                "description": r.get("description"),
                "html_url": r["html_url"],
            }
            for r in (res.get("repositories") or [])
        ]

    async def get_repo(self, owner: str, repo: str, token: Optional[str] = None) -> Dict[str, Any]:
        r = await self._api_request(f"/repos/{quote(owner, safe='')}/{quote(repo, safe='')}", token=token)
        return {
            "owner": (r.get("owner") or {}).get("login") or owner,
            "repo": r.get("name") or repo,
            "full_name": r["full_name"],
            "private": bool(r.get("private")),
            "default_branch": r.get("default_branch") or "main",
            "description": r.get("description"),
            "html_url": r["html_url"],
        }

    async def list_branches(self, owner: str, repo: str, token: Optional[str] = None) -> List[Dict[str, str]]:
        rows = await self._api_request(
            f"/repos/{quote(owner, safe='')}/{quote(repo, safe='')}/branches?per_page=100",
            token=token,
        )
        return [{"name": b["name"], "sha": (b.get("commit") or {}).get("sha") or ""} for b in rows]

    async def get_branch_head_sha(self, owner: str, repo: str, branch: str, token: Optional[str] = None) -> str:
        data = await self._api_request(
            f"/repos/{quote(owner, safe='')}/{quote(repo, safe='')}/branches/{quote(branch, safe='')}",
            token=token,
        )
        sha = (data.get("commit") or {}).get("sha")
        if not sha:
            raise GitHubApiError(404, f"Branch '{branch}' not found in {owner}/{repo}.")
        return str(sha)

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

    async def get_blob_text(self, owner: str, repo: str, blob_sha: str, token: Optional[str] = None) -> str:
        data = await self._api_request(
            f"/repos/{quote(owner, safe='')}/{quote(repo, safe='')}/git/blobs/{quote(blob_sha, safe='')}",
            token=token,
        )
        if data.get("encoding") == "base64" and isinstance(data.get("content"), str):
            return base64.b64decode(re.sub(r"\s+", "", data["content"])).decode("utf-8", errors="replace")
        return str(data.get("content") or "")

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
