"""Account-scoped model selection and encrypted provider credentials."""
import asyncio
import base64
import json
import os
import re
import uuid

import httpx
from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from fastapi import HTTPException
from sqlalchemy import select

from app.core.config import settings
from app.db.models import ProviderConnection, ProviderPreference
from app.providers.anthropic_provider import AnthropicProvider
from app.providers.catalog import ModelSpec, get_available_models
from app.providers.destinations import ProviderTransport
from app.providers.error_logging import log_provider_failure, stream_error_reason
from app.providers.gemini_provider import GeminiProvider
from app.providers.model_metadata import DEFAULT_CONTEXT_WINDOW, enrich_discovered_model, resolve_known_metadata
from app.providers.models import normalize_thinking
from app.providers.openai_provider import OpenAICompatibleProvider
from app.providers.registry import LLMProviderRegistry

PRESETS = {
    "openai": "https://api.openai.com/v1",
    "anthropic": "https://api.anthropic.com/v1",
    "gemini": "https://generativelanguage.googleapis.com/v1beta",
}


def cipher():
    try:
        key = base64.b64decode(settings.INTEGRATIONS_ENCRYPTION_KEY.get_secret_value(), validate=True)
        if len(key) != 32:
            raise ValueError()
        return AESGCM(key)
    except ValueError:
        raise HTTPException(503, "Personal provider connections are not configured.") from None


def credential_context(row):
    return json.dumps([str(row.user_id), str(row.id), row.provider, row.base_url]).encode()


def save_key(row, key):
    nonce = os.urandom(12)
    row.encrypted_key = base64.b64encode(nonce + cipher().encrypt(nonce, key.encode(), credential_context(row))).decode()
    row.key_suffix = key[-4:] if len(key) > 4 else ""


def read_key(row):
    try:
        data = base64.b64decode(row.encrypted_key, validate=True)
        return cipher().decrypt(data[:12], data[12:], credential_context(row)).decode()
    except (ValueError, InvalidTag):
        raise HTTPException(503, "The provider credential could not be read. Replace its key.") from None


async def owned_connection(db, owner, connection_id, *, lock=False):
    query = select(ProviderConnection).where(
        ProviderConnection.id == connection_id, ProviderConnection.user_id == owner,
    )
    row = await db.scalar(query.with_for_update() if lock else query)
    if row is None:
        raise HTTPException(404, "Provider connection not found.")
    return row


_NON_CHAT_TYPES = frozenset({
    "embedding", "embeddings", "image", "audio", "moderation", "rerank", "tts", "transcription",
})
_OPENAI_NON_CHAT_PREFIXES = (
    "text-embedding-", "embedding-", "whisper-", "tts-", "dall-e-", "gpt-image-", "sora-",
    "omni-moderation-", "text-moderation-", "babbage-", "davinci-",
    "text-davinci-", "text-curie-", "text-babbage-", "text-ada-",
)
_OPENAI_NON_CHAT_SUBSTRINGS = ("-realtime", "-transcribe", "-tts")
# OpenAI-compatible catalogs (NVIDIA NIM, Together, ...) list embedding, rerank, safety and
# speech models with no type field, so recognise them from the ID.
_NON_CHAT_ID_RE = re.compile(
    r"embed|rerank|guard|safety|reward|parakeet|canary|whisper|(?:^|[-_/])tts(?:$|[-_])|fastpitch|"
    r"nv-clip|bge-|stable-diffusion|sdxl|(?:^|[-_/])flux|streampetr|nemoretriever|content-safety|topic-control"
)


def _extract_model_rows(provider: str, payload):
    if isinstance(payload, list):
        return payload
    if isinstance(payload, dict):
        keys = ("models", "data", "items") if provider == "gemini" else ("data", "models", "items")
        for key in keys:
            rows = payload.get(key)
            if isinstance(rows, list):
                return rows
    raise ValueError("Unexpected model list payload")


def _is_chat_model(provider: str, raw_row) -> bool:
    if isinstance(raw_row, str):
        low_id = raw_row.strip().lower()
        if not low_id:
            return False
        if provider == "openai" and (
            low_id.startswith(_OPENAI_NON_CHAT_PREFIXES)
            or any(sub in low_id for sub in _OPENAI_NON_CHAT_SUBSTRINGS)
        ):
            return False
        return not (provider in {"openai", "custom"} and _NON_CHAT_ID_RE.search(low_id))
    if not isinstance(raw_row, dict):
        return False
    if provider == "gemini":
        methods = raw_row.get("supportedGenerationMethods")
        if not isinstance(methods, list) or "generateContent" not in methods:
            return False
    if raw_row.get("active") is False:
        return False
    model_type = str(raw_row.get("type") or "").strip().lower()
    if model_type in _NON_CHAT_TYPES:
        return False
    caps = raw_row.get("capabilities")
    if isinstance(caps, dict) and caps.get("completion_chat") is False:
        return False
    arch = raw_row.get("architecture")
    if isinstance(arch, dict):
        output_mods = arch.get("output_modalities")
        if isinstance(output_mods, list) and output_mods:
            if "text" not in {str(m).lower() for m in output_mods}:
                return False
    if provider in {"openai", "custom"} and _NON_CHAT_ID_RE.search(str(raw_row.get("id") or "").lower()):
        return False
    if provider == "openai":
        low_id = str(raw_row.get("id") or "").strip().lower()
        if low_id.startswith(_OPENAI_NON_CHAT_PREFIXES) or any(sub in low_id for sub in _OPENAI_NON_CHAT_SUBSTRINGS):
            return False
    return True


async def discover_models(provider, base_url, key):
    if provider == "anthropic":
        headers = {"x-api-key": key, "anthropic-version": "2023-06-01"}
    elif provider == "gemini":
        headers = {"x-goog-api-key": key}
    else:
        headers = {"Authorization": f"Bearer {key}"} if key else {}
    try:
        discovered = {}
        total_bytes = 0
        next_token = None
        seen_tokens = set()
        async with asyncio.timeout(30):
            async with httpx.AsyncClient(
                timeout=25, follow_redirects=False, trust_env=False,
                transport=ProviderTransport() if provider == "custom" else None,
            ) as client:
                for _page in range(10):
                    params = None
                    if provider == "gemini":
                        params = {"pageSize": 1000}
                        if next_token:
                            params["pageToken"] = next_token
                    elif provider == "anthropic":
                        params = {"limit": 1000}
                        if next_token:
                            params["after_id"] = next_token
                    stream_kwargs = {"headers": headers, **({"params": params} if params else {})}
                    async with client.stream("GET", base_url + "/models", **stream_kwargs) as response:
                        if provider == "custom" and response.status_code in {404, 405, 501}:
                            return None
                        if response.status_code != 200:
                            log_provider_failure(provider, "model_discovery", status=response.status_code)
                        if response.status_code in {401, 403}:
                            raise HTTPException(400, "The provider rejected this key.")
                        if response.status_code != 200:
                            raise HTTPException(502, f"Model discovery failed (HTTP {response.status_code}).")
                        data = bytearray()
                        async for chunk in response.aiter_bytes():
                            data.extend(chunk)
                            total_bytes += len(chunk)
                            if total_bytes > 10_000_000:
                                log_provider_failure(provider, "model_discovery", reason="response_too_large")
                                raise HTTPException(502, "The provider model list is too large.")
                    payload = json.loads(data)
                    for row in _extract_model_rows(provider, payload):
                        if not _is_chat_model(provider, row):
                            continue
                        enriched = enrich_discovered_model(provider, row)
                        if enriched and enriched["id"] not in discovered:
                            discovered[enriched["id"]] = enriched
                            if len(discovered) >= 2000:
                                return list(discovered.values())
                    next_token = None
                    if isinstance(payload, dict):
                        if provider == "gemini":
                            candidate = payload.get("nextPageToken")
                            if isinstance(candidate, str) and candidate and candidate not in seen_tokens:
                                next_token = candidate
                        elif provider == "anthropic" and payload.get("has_more"):
                            candidate = payload.get("last_id")
                            if isinstance(candidate, str) and candidate and candidate not in seen_tokens:
                                next_token = candidate
                    if not next_token:
                        break
                    seen_tokens.add(next_token)
        return list(discovered.values())
    except HTTPException:
        raise
    except (httpx.HTTPError, TimeoutError, ValueError, TypeError, KeyError, AttributeError) as error:
        reason = "timeout" if isinstance(error, (TimeoutError, httpx.TimeoutException)) else "request_failed"
        log_provider_failure(provider, "model_discovery", reason=reason, error=error)
        raise HTTPException(502, "Could not verify the provider or read its model list.") from None


async def verify_custom_key(base_url, key, model):
    """Verify a manual-model credential only after the user requests a paid test."""
    diagnostic = {"model": model, "secret": key}
    try:
        async with asyncio.timeout(15):
            async with httpx.AsyncClient(
                timeout=10, follow_redirects=False, trust_env=False, transport=ProviderTransport(),
            ) as client, client.stream(
                "POST", base_url + "/chat/completions", headers={"Authorization": f"Bearer {key}"},
                json={"model": model, "messages": [{"role": "user", "content": "Reply OK."}], "max_tokens": 1, "stream": True},
            ) as response:
                if response.status_code != 200:
                    log_provider_failure("custom", "key_verification", status=response.status_code, **diagnostic)
                    raise HTTPException(400, f"The provider test failed (HTTP {response.status_code}).")
                failure_reason = "incomplete_stream"
                async for line in response.aiter_lines():
                    if line.startswith("data:") and line[5:].strip() != "[DONE]":
                        event = json.loads(line[5:])
                        if event.get("error"):
                            failure_reason = stream_error_reason(event["error"])
                            break
                        if event.get("choices"):
                            return
                log_provider_failure("custom", "key_verification", reason=failure_reason, **diagnostic)
                raise HTTPException(502, "The provider test did not return a completion.")
    except (httpx.HTTPError, TimeoutError, ValueError, AttributeError) as error:
        reason = "timeout" if isinstance(error, (TimeoutError, httpx.TimeoutException)) else "request_failed"
        log_provider_failure("custom", "key_verification", reason=reason, error=error, **diagnostic)
        raise HTTPException(502, "Could not verify the replacement key.") from None


def connected_model(row, model):
    known = resolve_known_metadata(model["id"], provider=row.provider)
    saved_ctx = model.get("context_window")
    context_window = (
        int(saved_ctx)
        if isinstance(saved_ctx, int) and not isinstance(saved_ctx, bool) and saved_ctx >= 1024
        else int(known.get("context_window") or DEFAULT_CONTEXT_WINDOW)
    )
    saved_thinking = model.get("thinking")
    supports_thinking = (
        saved_thinking
        if isinstance(saved_thinking, bool)
        else bool(known.get("thinking", row.provider == "gemini"))
    )
    raw_saved_name = (model.get("name") or "").strip()
    display_name = (raw_saved_name if raw_saved_name and raw_saved_name != model["id"] else "") or known.get("name") or model["id"]
    description = (model.get("description") or "").strip() or "Uses your connection"
    return ModelSpec(
        id=f"connected:{row.id}:{model['id']}",
        name=display_name,
        provider=row.name,
        connection_id=str(row.id),
        model_name=model["id"],
        description=description,
        context_window=context_window,
        supports_vision=bool(model.get("vision", known.get("vision", False))),
        supports_tools=bool(model.get("tools", known.get("tools", False))),
        supports_thinking=supports_thinking,
    )


def included_models():
    models = get_available_models()
    names = {name.strip() for name in settings.INTEGRATIONS_INCLUDED_MODELS.split(",") if name.strip()}
    if not names:
        return models
    filtered = [m for m in models if m.id in names or m.model_name in names]
    default = next((m for m in filtered if m.is_default), filtered[0] if filtered else None)
    return [m.model_copy(update={"is_default": m is default}) for m in filtered]


async def available_models(db, owner):
    built_in = included_models()
    if owner is None:
        return built_in
    rows = await db.scalars(select(ProviderConnection).where(ProviderConnection.user_id == owner).order_by(ProviderConnection.name))
    models = built_in + [connected_model(row, model) for row in rows for model in row.models]
    preference = await db.get(ProviderPreference, owner)
    if preference and any(model.id == preference.default_model_id for model in models):
        return [model.model_copy(update={"is_default": model.id == preference.default_model_id}) for model in models]
    return models


async def resolve_model(db, owner, model_id, thinking=None):
    if model_id is None and owner is not None:
        preference = await db.get(ProviderPreference, owner)
        if preference:
            model_id = preference.default_model_id
    if not (model_id or "").startswith("connected:"):
        models = included_models()
        if not models:
            raise HTTPException(503, "No included model is configured.")
        spec = next((m for m in models if model_id in {m.id, m.model_name}), None)
        if spec is None and model_id is not None:
            raise HTTPException(404, "The selected model is unavailable. Choose another model.")
        spec = spec or next((m for m in models if m.is_default), models[0])
        return LLMProviderRegistry.get_provider(spec.id, thinking=thinking), spec

    if owner is None:
        raise HTTPException(404, "The selected model is unavailable.")
    try:
        _, connection_id, name = model_id.split(":", 2)
        connection_id = uuid.UUID(connection_id)
    except ValueError:
        raise HTTPException(404, "The selected model is unavailable.") from None
    row = await owned_connection(db, owner, connection_id)
    model = next((m for m in row.models if m["id"] == name), None)
    if model is None:
        raise HTTPException(404, "The selected model is unavailable. Choose another model.")
    spec = connected_model(row, model)
    key = read_key(row)
    if row.provider == "gemini":
        provider = GeminiProvider(spec.id, name, api_key=key)
    elif row.provider == "anthropic":
        provider = AnthropicProvider(spec.id, name, api_key=key, base_url=row.base_url)
    else:
        provider = OpenAICompatibleProvider(
            spec.id, name, api_key=key, base_url=row.base_url, custom_endpoint=row.provider == "custom",
        )
    provider.supports_thinking = spec.supports_thinking
    provider.thinking = normalize_thinking(thinking)
    return provider, spec
