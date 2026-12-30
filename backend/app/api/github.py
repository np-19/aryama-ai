"""GitHub App OAuth, external connections, and webhook endpoints."""
import json
import secrets
import time
from typing import Any, Dict, List, Optional
from urllib.parse import urlencode, urlsplit, urlunsplit
import uuid
from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import RedirectResponse
from sqlalchemy import delete, select, text, update
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.auth import get_current_user
from app.core.config import settings
from app.core.queue import get_and_delete_redis_key, set_redis_ex
from app.db.database import get_db
from app.db.models import Document, ExternalConnection, SpaceSource, User
from app.services.github_client import GitHubClient, parse_github_repo_input, verify_webhook_signature
from app.services.github_config import is_github_app_configured, read_github_config
from app.services.github_connections import (
    encrypt_token,
    get_user_token_for_connection,
    resolve_github_access_token,
)
from app.services.provider_connections import cipher
from app.services.source_sync import source_sync_scheduler

router = APIRouter(tags=["connections"])

STATE_TTL_SECONDS = 600
MAX_WEBHOOK_BODY = 5 * 1024 * 1024
_memory_states: Dict[str, Dict[str, Any]] = {}


def _sanitize_return_to(raw: Any) -> str:
    if not isinstance(raw, str) or not raw.startswith("/") or raw.startswith("//"):
        return "/"
    return raw[:500]


def _append_query(base: str, params: Dict[str, str]) -> str:
    parts = urlsplit(base)
    existing = parts.query
    added = urlencode(params)
    query = f"{existing}&{added}" if existing else added
    return urlunsplit((parts.scheme, parts.netloc, parts.path, query, parts.fragment))


async def _save_state(state: str, payload: Dict[str, Any]) -> None:
    stored = await set_redis_ex(f"github_oauth_state:{state}", STATE_TTL_SECONDS, json.dumps(payload))
    if not stored:
        now = time.time()
        expired = [k for k, v in _memory_states.items() if now - float(v.get("created_at", 0)) > STATE_TTL_SECONDS]
        for k in expired:
            _memory_states.pop(k, None)
        _memory_states[state] = payload


async def _consume_state(state: str) -> Optional[Dict[str, Any]]:
    if not state:
        return None
    from_redis = await get_and_delete_redis_key(f"github_oauth_state:{state}")
    if from_redis:
        try:
            return json.loads(from_redis)
        except Exception:
            return None
    mem = _memory_states.pop(state, None)
    if mem and time.time() - float(mem.get("created_at", 0)) > STATE_TTL_SECONDS:
        return None
    return mem


def _callback_url_for(request: Request) -> str:
    proto = (request.headers.get("x-forwarded-proto") or "").split(",")[0].strip() or request.url.scheme or "http"
    host = request.headers.get("x-forwarded-host") or request.headers.get("host") or "localhost:8000"
    return f"{proto}://{host}/api/connections/github/callback"


@router.get("/connections")
async def list_connections(
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    gh_cfg = read_github_config()
    rows = (await db.scalars(
        select(ExternalConnection)
        .where(ExternalConnection.user_id == current_user.id)
        .order_by(ExternalConnection.created_at.desc())
    )).all()
    return {
        "connections": [
            {
                "id": str(r.id),
                "provider": r.provider,
                "auth_type": r.auth_type,
                "account_login": r.account_login,
                "installation_id": r.installation_id,
                "scopes": r.scopes or [],
                "created_at": r.created_at.isoformat(),
                "updated_at": r.updated_at.isoformat(),
            }
            for r in rows
        ],
        "github_app_configured": is_github_app_configured(gh_cfg),
        "github_app_install_url": (
            f"{gh_cfg.oauth_base_url}/apps/{gh_cfg.app_slug}/installations/new"
            if gh_cfg.app_slug else None
        ),
    }


@router.post("/connections/github/start")
async def start_github_connection(
    request: Request,
    current_user: User = Depends(get_current_user),
):
    gh_cfg = read_github_config()
    if not is_github_app_configured(gh_cfg):
        raise HTTPException(503, "GitHub App integration is not configured on this server.")
    cipher()
    try:
        body = await request.json()
        if not isinstance(body, dict):
            body = {}
    except Exception:
        body = {}

    return_to = _sanitize_return_to(body.get("return_to"))
    mode = "install" if body.get("mode") == "install" else "oauth"
    state = secrets.token_urlsafe(24)
    await _save_state(state, {"user_id": str(current_user.id), "return_to": return_to, "created_at": time.time()})

    redirect_uri = _callback_url_for(request)
    if mode == "install" and gh_cfg.app_slug:
        url = f"{gh_cfg.oauth_base_url}/apps/{gh_cfg.app_slug}/installations/new?state={state}"
    else:
        url = (
            f"{gh_cfg.oauth_base_url}/login/oauth/authorize"
            f"?{urlencode({'client_id': gh_cfg.client_id, 'redirect_uri': redirect_uri, 'state': state})}"
        )
    return {"url": url, "state": state}


@router.get("/connections/github/callback")
async def github_oauth_callback(
    request: Request,
    code: str = Query(default=""),
    state: str = Query(default=""),
    installation_id: Optional[str] = Query(default=None),
    error: Optional[str] = Query(default=None),
    db: AsyncSession = Depends(get_db),
):
    frontend_origin = (settings.FRONTEND_URL or "http://localhost:5173").rstrip("/")
    state_payload = await _consume_state(state)
    if not state_payload:
        return RedirectResponse(
            _append_query(frontend_origin, {"github": "error", "reason": "invalid_state"}),
            status_code=302,
        )

    target_base = f"{frontend_origin}{state_payload['return_to']}"
    if error or not code:
        return RedirectResponse(
            _append_query(target_base, {"github": "error", "reason": error or "missing_code"}),
            status_code=302,
        )

    gh_cfg = read_github_config()
    gh_client = GitHubClient(gh_cfg)
    try:
        cipher()
        token_data = await gh_client.exchange_oauth_code(code, _callback_url_for(request))
        gh_user = await gh_client.get_authenticated_user(token_data["access_token"])
        try:
            installations = await gh_client.list_user_installations(token_data["access_token"])
        except Exception:
            installations = []
        inst_id = installation_id or (str(installations[0]["id"]) if installations and installations[0].get("id") else None)

        uid = uuid.UUID(str(state_payload["user_id"]))
        existing = await db.scalar(
            select(ExternalConnection).where(
                ExternalConnection.user_id == uid,
                ExternalConnection.provider == "github",
                ExternalConnection.external_account_id == str(gh_user["id"]),
            )
        )
        conn_id = existing.id if existing else uuid.uuid4()
        enc_access = encrypt_token(str(conn_id), str(uid), "github", gh_cfg.api_base_url, token_data["access_token"])
        enc_refresh = (
            encrypt_token(str(conn_id), str(uid), "github", gh_cfg.api_base_url, token_data["refresh_token"])
            if token_data.get("refresh_token") else ""
        )
        from datetime import datetime, timedelta, timezone
        expires_at = (
            datetime.now(timezone.utc) + timedelta(seconds=int(token_data["expires_in"]))
            if token_data.get("expires_in") else None
        )
        raw_scope = token_data.get("scope") or ""
        scopes = [s for s in raw_scope.replace(",", " ").split() if s]

        stmt = pg_insert(ExternalConnection).values(
            id=conn_id,
            user_id=uid,
            provider="github",
            auth_type="github_app",
            external_account_id=str(gh_user["id"]),
            account_login=gh_user["login"],
            installation_id=inst_id,
            scopes=scopes,
            encrypted_access_token=enc_access,
            encrypted_refresh_token=enc_refresh,
            token_expires_at=expires_at,
            meta={"installations_count": len(installations)},
        ).on_conflict_do_update(
            index_elements=["user_id", "provider", "external_account_id"],
            set_={
                "account_login": gh_user["login"],
                "installation_id": text("COALESCE(excluded.installation_id, external_connections.installation_id)"),
                "scopes": scopes,
                "encrypted_access_token": enc_access,
                "encrypted_refresh_token": (
                    enc_refresh if enc_refresh else ExternalConnection.encrypted_refresh_token
                ),
                "token_expires_at": expires_at,
                "updated_at": text("now()"),
            },
        )
        await db.execute(stmt)
        await db.commit()
        return RedirectResponse(_append_query(target_base, {"github": "connected"}), status_code=302)
    except Exception as exc:
        reason = str(exc)[:120] or "oauth_failed"
        return RedirectResponse(_append_query(target_base, {"github": "error", "reason": reason}), status_code=302)


@router.get("/connections/github/repos")
async def list_github_repos(
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    conn = await db.scalar(
        select(ExternalConnection)
        .where(ExternalConnection.user_id == current_user.id, ExternalConnection.provider == "github")
        .order_by(ExternalConnection.updated_at.desc())
        .limit(1)
    )
    if not conn:
        return {"connection_id": None, "account_login": None, "repos": []}

    gh_cfg = read_github_config()
    gh_client = GitHubClient(gh_cfg)
    user_token = await get_user_token_for_connection(db, gh_client, gh_cfg, conn)
    if not user_token:
        return {"connection_id": str(conn.id), "account_login": conn.account_login, "repos": []}

    try:
        installations = await gh_client.list_user_installations(user_token)
    except Exception:
        installations = [{"id": conn.installation_id}] if conn.installation_id else []

    repos: List[Dict[str, Any]] = []
    seen = set()
    for inst in installations:
        inst_id = str(inst["id"])
        try:
            items = await gh_client.list_installation_repos(user_token, inst_id)
        except Exception:
            items = []
        for r in items:
            if r["full_name"] in seen:
                continue
            seen.add(r["full_name"])
            repos.append({**r, "installation_id": inst_id})

    await db.commit()
    return {"connection_id": str(conn.id), "account_login": conn.account_login, "repos": repos}


@router.get("/connections/github/repos/{owner}/{repo}/branches")
async def list_github_repo_branches(
    owner: str,
    repo: str,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    parsed = parse_github_repo_input(f"{owner}/{repo}")
    if not parsed:
        raise HTTPException(400, "Invalid repository name.")

    gh_cfg = read_github_config()
    gh_client = GitHubClient(gh_cfg)
    conn = await db.scalar(
        select(ExternalConnection)
        .where(ExternalConnection.user_id == current_user.id, ExternalConnection.provider == "github")
        .order_by(ExternalConnection.updated_at.desc())
        .limit(1)
    )
    token = (
        await resolve_github_access_token(db, gh_client, gh_cfg, str(conn.id), str(current_user.id))
        if conn else None
    )
    branches = await gh_client.list_branches(parsed["owner"], parsed["repo"], token=token)
    return {"branches": branches}


@router.delete("/connections/{connection_id}")
async def delete_connection(
    connection_id: str,
    purge: bool = Query(default=False),
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    try:
        cid = uuid.UUID(str(connection_id))
    except ValueError:
        raise HTTPException(400, "Invalid connection ID")

    conn = await db.scalar(
        select(ExternalConnection).where(
            ExternalConnection.id == cid,
            ExternalConnection.user_id == current_user.id,
        )
    )
    if not conn:
        raise HTTPException(404, "Connection not found.")

    if purge:
        await db.execute(
            delete(SpaceSource).where(
                SpaceSource.connection_id == cid,
                SpaceSource.user_id == current_user.id,
                text("COALESCE((config->>'is_private')::boolean, false) = true"),
            )
        )
        await db.execute(
            update(SpaceSource)
            .where(SpaceSource.connection_id == cid, SpaceSource.user_id == current_user.id)
            .values(connection_id=None)
        )
    else:
        await db.execute(
            text("""
                UPDATE space_sources
                SET connection_id = NULL,
                    status = CASE WHEN COALESCE((config->>'is_private')::boolean, false) THEN 'disconnected' ELSE status END,
                    error_message = CASE WHEN COALESCE((config->>'is_private')::boolean, false) THEN 'GitHub connection removed. Reconnect to sync.' ELSE error_message END,
                    updated_at = now()
                WHERE connection_id = :cid AND user_id = :uid
            """),
            {"cid": cid, "uid": current_user.id},
        )
    await db.delete(conn)
    await db.commit()
    return {"status": "deleted", "connection_id": str(cid)}


@router.post("/webhooks/github")
async def github_webhook(request: Request, db: AsyncSession = Depends(get_db)):
    gh_cfg = read_github_config()
    if not gh_cfg.webhook_secret:
        raise HTTPException(503, "GitHub webhook secret is not configured.")

    raw_body = await request.body()
    if len(raw_body) > MAX_WEBHOOK_BODY:
        raise HTTPException(413, "Request body is too large.")

    sig = request.headers.get("x-hub-signature-256")
    if not verify_webhook_signature(raw_body, sig, gh_cfg.webhook_secret):
        raise HTTPException(401, "Invalid webhook signature.")

    event = request.headers.get("x-github-event") or ""
    try:
        payload = json.loads(raw_body.decode("utf-8"))
        if not isinstance(payload, dict):
            raise ValueError()
    except Exception:
        raise HTTPException(400, "Invalid JSON webhook payload.")

    if event == "ping":
        return {"ok": True}

    if event == "push":
        ref = str(payload.get("ref") or "")
        branch = ref.removeprefix("refs/heads/") if ref.startswith("refs/heads/") else ""
        repo_obj = payload.get("repository") or {}
        owner_obj = repo_obj.get("owner") or {}
        owner = str(owner_obj.get("login") or owner_obj.get("name") or "")
        repo = str(repo_obj.get("name") or "")
        if owner and repo and branch:
            matched = (await db.execute(
                text("""
                    SELECT id, user_id FROM space_sources
                    WHERE kind = 'github_repo'
                      AND status <> 'disconnected'
                      AND lower(config->>'owner') = lower(:owner)
                      AND lower(config->>'repo') = lower(:repo)
                      AND (config->>'branch' = :branch OR COALESCE(config->>'branch', '') = '')
                """),
                {"owner": owner, "repo": repo, "branch": branch},
            )).fetchall()
            for src in matched:
                await db.execute(
                    text("UPDATE space_sources SET status = 'queued', error_message = NULL, updated_at = now() WHERE id = :sid"),
                    {"sid": src.id},
                )
            await db.commit()
            for src in matched:
                await source_sync_scheduler.schedule(str(src.id), str(src.user_id))
            return {"ok": True, "queued": len(matched)}

    if event == "installation":
        action = str(payload.get("action") or "")
        inst_id = str((payload.get("installation") or {}).get("id") or "")
        if inst_id and action in ("deleted", "suspend"):
            srcs = (await db.execute(
                text("""
                    SELECT s.id FROM space_sources s
                    LEFT JOIN external_connections c ON s.connection_id = c.id
                    WHERE s.kind = 'github_repo'
                      AND (s.config->>'installation_id' = :inst_id OR c.installation_id = :inst_id)
                      AND COALESCE((s.config->>'is_private')::boolean, false) = true
                """),
                {"inst_id": inst_id},
            )).fetchall()
            for src in srcs:
                await db.execute(delete(Document).where(Document.source_id == src.id))
                await db.execute(
                    text("UPDATE space_sources SET status = 'disconnected', item_count = 0, error_message = 'GitHub App installation was removed.', updated_at = now() WHERE id = :sid"),
                    {"sid": src.id},
                )
            if action == "deleted":
                await db.execute(
                    text("UPDATE external_connections SET installation_id = NULL WHERE provider = 'github' AND installation_id = :inst_id"),
                    {"inst_id": inst_id},
                )
            await db.commit()
        return {"ok": True}

    if event == "installation_repositories":
        action = str(payload.get("action") or "")
        inst_id = str((payload.get("installation") or {}).get("id") or "")
        removed = payload.get("repositories_removed") or []
        if inst_id and action == "removed" and isinstance(removed, list):
            for r in removed:
                full_name = str(r.get("full_name") or "") if isinstance(r, dict) else ""
                if "/" not in full_name:
                    continue
                owner, repo = full_name.split("/", 1)
                srcs = (await db.execute(
                    text("""
                        SELECT s.id FROM space_sources s
                        LEFT JOIN external_connections c ON s.connection_id = c.id
                        WHERE s.kind = 'github_repo'
                          AND (s.config->>'installation_id' = :inst_id OR c.installation_id = :inst_id)
                          AND lower(s.config->>'owner') = lower(:owner)
                          AND lower(s.config->>'repo') = lower(:repo)
                          AND COALESCE((s.config->>'is_private')::boolean, false) = true
                    """),
                    {"inst_id": inst_id, "owner": owner, "repo": repo},
                )).fetchall()
                for src in srcs:
                    await db.execute(delete(Document).where(Document.source_id == src.id))
                    await db.execute(
                        text("UPDATE space_sources SET status = 'disconnected', item_count = 0, error_message = 'Repository access was revoked in GitHub.', updated_at = now() WHERE id = :sid"),
                        {"sid": src.id},
                    )
            await db.commit()
        return {"ok": True}

    return {"ok": True}
