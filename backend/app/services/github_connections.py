"""Encrypted GitHub OAuth & App installation token helpers (AES-GCM compatible with TS backend)."""
import base64
from datetime import datetime, timedelta, timezone
import json
import os
from typing import Optional
import uuid
from cryptography.exceptions import InvalidTag
from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import ExternalConnection
from app.services.github_client import GitHubClient
from app.services.github_config import GitHubConfig, is_github_app_configured
from app.services.provider_connections import cipher


def credential_context_for_connection(conn_id: str, user_id: str, provider: str, api_base_url: str) -> bytes:
    return json.dumps([str(user_id), str(conn_id), provider, api_base_url]).encode()


def encrypt_token(conn_id: str, user_id: str, provider: str, api_base_url: str, secret: str) -> str:
    nonce = os.urandom(12)
    aad = credential_context_for_connection(conn_id, user_id, provider, api_base_url)
    return base64.b64encode(nonce + cipher().encrypt(nonce, secret.encode("utf-8"), aad)).decode("ascii")


def decrypt_token(conn_id: str, user_id: str, provider: str, api_base_url: str, envelope: str) -> str:
    try:
        blob = base64.b64decode(envelope, validate=True)
        if len(blob) < 28:
            raise ValueError()
        aad = credential_context_for_connection(conn_id, user_id, provider, api_base_url)
        return cipher().decrypt(blob[:12], blob[12:], aad).decode("utf-8")
    except (ValueError, InvalidTag):
        raise HTTPException(503, "The provider credential could not be read. Replace its key.") from None


async def get_user_token_for_connection(
    db: AsyncSession,
    github_client: GitHubClient,
    github_config: GitHubConfig,
    row: ExternalConnection,
) -> Optional[str]:
    if not row.encrypted_access_token:
        return None
    access_token = decrypt_token(
        str(row.id), str(row.user_id), row.provider, github_config.api_base_url, row.encrypted_access_token,
    )
    now = datetime.now(timezone.utc)
    expired = bool(row.token_expires_at and row.token_expires_at <= now + timedelta(seconds=60))
    if not expired or not row.encrypted_refresh_token or not is_github_app_configured(github_config):
        return access_token

    refresh_token = decrypt_token(
        str(row.id), str(row.user_id), row.provider, github_config.api_base_url, row.encrypted_refresh_token,
    )
    refreshed = await github_client.refresh_user_token(refresh_token)
    row.encrypted_access_token = encrypt_token(
        str(row.id), str(row.user_id), row.provider, github_config.api_base_url, refreshed["access_token"],
    )
    if refreshed.get("refresh_token"):
        row.encrypted_refresh_token = encrypt_token(
            str(row.id), str(row.user_id), row.provider, github_config.api_base_url, refreshed["refresh_token"],
        )
    if refreshed.get("expires_in"):
        row.token_expires_at = now + timedelta(seconds=int(refreshed["expires_in"]))
    await db.flush()
    return str(refreshed["access_token"])


async def resolve_github_access_token(
    db: AsyncSession,
    github_client: GitHubClient,
    github_config: GitHubConfig,
    connection_id: Optional[str],
    user_id: str,
    installation_id_override: Optional[str] = None,
) -> Optional[str]:
    if not connection_id:
        return None
    try:
        cid = uuid.UUID(str(connection_id))
        uid = uuid.UUID(str(user_id))
    except ValueError:
        return None
    row = await db.scalar(
        select(ExternalConnection).where(
            ExternalConnection.id == cid,
            ExternalConnection.user_id == uid,
            ExternalConnection.provider == "github",
        )
    )
    if not row:
        return None

    target_install_id = installation_id_override or row.installation_id
    if target_install_id and is_github_app_configured(github_config):
        try:
            return await github_client.get_installation_token(str(target_install_id))
        except Exception:
            pass

    return await get_user_token_for_connection(db, github_client, github_config, row)


async def resolve_optional_user_token(
    db: Optional[AsyncSession],
    github_client: GitHubClient,
    github_config: GitHubConfig,
    user_id: Optional[str],
) -> Optional[str]:
    """Return the user's OAuth token (never an installation token) for public repo/URL requests."""
    if not db or not user_id:
        return None
    try:
        uid = uuid.UUID(str(user_id))
        row = await db.scalar(
            select(ExternalConnection)
            .where(ExternalConnection.user_id == uid, ExternalConnection.provider == "github")
            .order_by(ExternalConnection.updated_at.desc())
            .limit(1)
        )
        if not row:
            return None
        return await get_user_token_for_connection(db, github_client, github_config, row)
    except Exception:
        return None
