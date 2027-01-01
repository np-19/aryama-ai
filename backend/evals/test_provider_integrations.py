import base64
import socket
import uuid
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock, patch

import httpx
import pytest
from fastapi import HTTPException
from sqlalchemy.dialects import postgresql

from app.api.auth import get_current_user
from app.core.config import settings
from app.db.database import get_db
from app.db.models import ProviderConnection
from app.main import app
from app.providers.destinations import BoundedProviderStream, ProviderTransport, custom_base_url
from app.services.provider_connections import read_key, resolve_model, save_key
from pydantic import SecretStr


@pytest.fixture
def encrypted(monkeypatch):
    monkeypatch.setattr(settings, "INTEGRATIONS_ENCRYPTION_KEY", SecretStr(base64.b64encode(b"A" * 32).decode()))


def connection(owner):
    return ProviderConnection(
        id=uuid.uuid4(), user_id=owner, provider="custom", name="Personal",
        base_url="https://gateway.example/v1", models=[{"id": "chat", "vision": False, "tools": False}],
    )


def test_credential_is_bound_to_owner_and_destination(encrypted):
    row = connection(uuid.uuid4())
    save_key(row, "test-provider-secret")
    assert "test-provider-secret" not in row.encrypted_key
    assert read_key(row) == "test-provider-secret"
    row.base_url = "https://other.example/v1"
    with pytest.raises(HTTPException, match="Replace its key"):
        read_key(row)


@pytest.mark.parametrize("url", [
    "https://name:secret@somewhere.example/v1", "http://example.com/v1",
    "https://example.com:8443/v1", "https://example.com/v1?token=123",
])
def test_rejects_unsafe_base_urls(url):
    with pytest.raises(ValueError):
        custom_base_url(url)


@pytest.mark.asyncio
@pytest.mark.parametrize("ip", ["127.0.0.1", "169.254.169.254", "100.64.0.23", "::ffff:127.0.0.1"])
async def test_transport_blocks_unsafe_addresses_before_connection(ip):
    transport = ProviderTransport()
    transport.transport.handle_async_request = AsyncMock()
    request = httpx.Request("GET", "https://gateway.example/v1/models", headers={"Authorization": "Bearer secret"})
    with patch("asyncio.BaseEventLoop.getaddrinfo", new=AsyncMock(return_value=[
        (socket.AF_INET, socket.SOCK_STREAM, 6, "", (ip, 443)),
    ])):
        with pytest.raises(httpx.ConnectError, match="disallowed"):
            await transport.handle_async_request(request)
    transport.transport.handle_async_request.assert_not_awaited()
    await transport.aclose()


@pytest.mark.asyncio
async def test_transport_pins_public_ip_and_keeps_original_tls_hostname():
    transport = ProviderTransport()
    send = transport.transport.handle_async_request = AsyncMock(return_value=httpx.Response(302))
    request = httpx.Request("GET", "https://gateway.example/v1/models")
    with patch("asyncio.BaseEventLoop.getaddrinfo", new=AsyncMock(return_value=[
        (socket.AF_INET, socket.SOCK_STREAM, 6, "", ("8.8.8.8", 443)),
    ])):
        result = await transport.handle_async_request(request)
    assert result.status_code == 302
    assert send.await_args.args[0].url.host == "8.8.8.8"
    assert request.headers["host"] == "gateway.example"
    assert request.extensions["sni_hostname"] == "gateway.example"
    await transport.aclose()


@pytest.mark.asyncio
async def test_custom_provider_response_has_a_byte_limit(monkeypatch):
    monkeypatch.setattr("app.providers.destinations.MAX_PROVIDER_RESPONSE_BYTES", 4)
    stream = BoundedProviderStream(httpx.ByteStream(b"12345"))
    with pytest.raises(httpx.ReadError, match="too large"):
        _ = [chunk async for chunk in stream]
    await stream.aclose()


@pytest.mark.asyncio
async def test_model_discovery_works_before_the_encryption_key_is_configured(monkeypatch):
    # Discovery only forwards the key for this one request. It must not depend on
    # server-side storage being configured, or the connect form can never list models.
    monkeypatch.setattr(settings, "INTEGRATIONS_ENCRYPTION_KEY", SecretStr(""))
    active_user = SimpleNamespace(id=uuid.uuid4())

    async def current_user():
        return active_user

    async def database():
        return SimpleNamespace()

    with patch.dict(app.dependency_overrides, {get_current_user: current_user, get_db: database}), \
         patch("app.api.integrations.discover_models", new=AsyncMock(return_value=["model-a"])) as discover:
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            response = await client.post("/api/integrations/discover", json={
                "provider": "custom", "base_url": "https://gateway.example/v1", "api_key": "provider-secret",
            })

    assert response.status_code == 200
    assert response.json() == {"models": ["model-a"]}
    discover.assert_awaited_once_with("custom", "https://gateway.example/v1", "provider-secret")


@pytest.mark.asyncio
async def test_integration_routes_redact_keys_and_scope_connection_access(encrypted):
    owner, other = uuid.uuid4(), uuid.uuid4()
    active_user = SimpleNamespace(id=owner)
    rows = {}

    async def scalar(statement):
        params = statement.compile(dialect=postgresql.dialect()).params.values()
        return next((row for row in rows.values() if row.id in params and row.user_id in params), None)

    async def drop(row):
        del rows[row.id]

    db = SimpleNamespace(
        scalar=scalar, scalars=AsyncMock(side_effect=lambda *_: [r for r in rows.values() if r.user_id == active_user.id]),
        add=Mock(side_effect=lambda row: rows.update({row.id: row})),
        commit=AsyncMock(), execute=AsyncMock(), delete=drop, get=AsyncMock(return_value=None),
    )
    async def current_user():
        return active_user

    async def database():
        return db

    with patch.dict(app.dependency_overrides, {
        get_current_user: current_user,
        get_db: database,
    }), patch("app.api.integrations.discover_models", new=AsyncMock(return_value=None)) as discover:
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            secret = "test-provider-secret"
            request = {
                "provider": "custom", "base_url": "https://gateway.example/v1",
                "name": "Personal", "api_key": secret, "models": [{"id": "chat"}],
            }
            invalid = await client.post("/api/integrations", json={**request, "api_key": [secret]})
            assert invalid.status_code == 422 and secret not in invalid.text
            added = await client.post("/api/integrations", json=request)
            assert added.status_code == 201 and secret not in added.text
            row, = rows.values()
            route = "/api/integrations/" + added.json()["id"]
            model_id = f"connected:{row.id}:chat"
            provider, spec = await resolve_model(db, owner, model_id)
            assert provider.api_key == secret and spec.id == model_id
            replacement = await client.put(route + "/key", json={"api_key": "replacement"})
            assert replacement.status_code == 409 and read_key(row) == secret
            with patch("app.api.integrations.verify_custom_key", new=AsyncMock()) as verify:
                response = await client.put(route + "/key", json={"api_key": "new-key", "test_model": "chat"})
                assert response.status_code == 200
                verify.assert_awaited_once_with(row.base_url, "new-key", "chat")
                assert read_key(row) == "new-key"
            active_user.id = other
            assert (await client.get("/api/integrations")).json() == []
            assert (await client.delete(route)).status_code == 404
            with pytest.raises(HTTPException, match="not found"):
                await resolve_model(db, other, model_id)
            with pytest.raises(HTTPException, match="unavailable"):
                await resolve_model(db, None, model_id)
            active_user.id = owner
            discover.return_value = ["chat"]
            assert (await client.put(route + "/key", json={"api_key": "replacement"})).status_code == 200
            assert read_key(row) == "replacement"
            assert (await client.delete(route)).status_code == 204
            with pytest.raises(HTTPException, match="not found"):
                await resolve_model(db, owner, model_id)


@pytest.mark.asyncio
async def test_anthropic_stream_normalizes_cache_usage_and_tools():
    from app.providers.anthropic_provider import AnthropicProvider
    from app.providers.models import LLMChunkType, LLMMessage, LLMToolDeclaration, Role
    from evals.test_providers import _make_mock_stream_client
    import json

    frames = [
        {"type": "message_start", "message": {"usage": {
            "input_tokens": 5, "cache_read_input_tokens": 512, "cache_creation_input_tokens": 7,
        }}},
        {"type": "content_block_start", "index": 0, "content_block": {
            "type": "tool_use", "id": "tool1", "name": "calculator", "input": {},
        }},
        {"type": "content_block_delta", "index": 0, "delta": {
            "type": "input_json_delta", "partial_json": '{"expression":"1+1"}',
        }},
        {"type": "content_block_stop", "index": 0},
        {"type": "message_delta", "delta": {"stop_reason": "tool_use"}, "usage": {"output_tokens": 9}},
        {"type": "message_stop"},
    ]
    payloads = []
    client = _make_mock_stream_client(["data: " + json.dumps(frame) for frame in frames], payloads)
    provider = AnthropicProvider("connected:test:haiku", "claude-haiku-5-5", "test-key", "https://api.anthropic.com/v1")
    tools = [LLMToolDeclaration(name="calculator", description="Calculate", parameters={
        "type": "OBJECT", "properties": {"expression": {"type": "STRING"}}, "required": ["expression"],
    })]
    with patch("app.providers.anthropic_provider.httpx.AsyncClient", client):
        chunks = [c async for c in provider.stream_chat([LLMMessage(role=Role.USER, content="Calculate")], "System", tools)]
    assert payloads[0]["tools"][0]["input_schema"]["properties"]["expression"]["type"] == "string"
    assert payloads[0]["cache_control"] == {"type": "ephemeral"}
    assert chunks[0].tool_call == {"id": "tool1", "name": "calculator", "args": {"expression": "1+1"}}
    assert chunks[1].usage["input_tokens"] == 524
    assert chunks[1].usage["cached_tokens"] == 512
    assert chunks[-1].type == LLMChunkType.DONE


def test_model_metadata_enrichment_from_provider_payload_and_registry():
    from app.providers.model_metadata import enrich_discovered_model
    from app.services.provider_connections import connected_model

    # 1. OpenRouter / custom gateway rich payload wins over fallbacks
    custom = enrich_discovered_model("custom", {
        "id": "openai/gpt-4o-mini",
        "name": "GPT-4o Mini",
        "context_length": 128000,
        "architecture": {"input_modalities": ["text", "image"]},
        "supported_parameters": ["tools", "temperature"],
        "description": "Fast multimodal model",
    })
    assert custom == {
        "id": "openai/gpt-4o-mini",
        "name": "GPT-4o Mini",
        "context_window": 128000,
        "vision": True,
        "tools": True,
        "thinking": False,
        "description": "Fast multimodal model",
    }

    # 2. Gemini /v1beta/models payload extracts displayName, inputTokenLimit, thinking
    gem = enrich_discovered_model("gemini", {
        "name": "models/gemini-2.5-pro",
        "displayName": "Gemini 2.5 Pro",
        "inputTokenLimit": 1048576,
        "thinking": True,
    })
    assert gem["id"] == "gemini-2.5-pro"
    assert gem["name"] == "Gemini 2.5 Pro"
    assert gem["context_window"] == 1048576
    assert gem["vision"] is True and gem["tools"] is True and gem["thinking"] is True

    # 3. Bare OpenAI /v1/models item falls back to family registry
    oa = enrich_discovered_model("openai", {"id": "gpt-4.1"})
    assert oa["context_window"] == 1_047_576
    assert oa["vision"] is True and oa["tools"] is True and oa["thinking"] is False

    # 4. connected_model respects stored metadata AND enriches legacy rows lacking context_window
    row = ProviderConnection(
        id=uuid.uuid4(), user_id=uuid.uuid4(), provider="anthropic", name="Anthropic",
        base_url="https://api.anthropic.com/v1", models=[],
    )
    saved_spec = connected_model(row, {
        "id": "claude-sonnet-4-5",
        "name": "Claude Sonnet 4.5",
        "context_window": 200000,
        "vision": True,
        "tools": True,
        "thinking": True,
    })
    assert saved_spec.name == "Claude Sonnet 4.5"
    assert saved_spec.context_window == 200000
    assert saved_spec.supports_vision is True and saved_spec.supports_tools is True and saved_spec.supports_thinking is True

    legacy_spec = connected_model(row, {"id": "claude-sonnet-4-5", "vision": True, "tools": True})
    assert legacy_spec.context_window == 200000
    assert legacy_spec.supports_thinking is True


def test_model_metadata_names_context_windows_and_capabilities_across_families():
    from app.providers.model_metadata import enrich_discovered_model, resolve_known_metadata

    cases = [
        ("openai", {"id": "gpt-4.1-mini"}, "GPT-4.1 Mini", 1_047_576, True, True, False),
        ("openai", {"id": "gpt-5.4-pro"}, "GPT-5.4 Pro", 1_050_000, True, True, True),
        ("openai", {"id": "gpt-5-chat-latest"}, "GPT-5 Chat Latest", 128_000, True, True, False),
        ("openai", {"id": "o1-preview"}, "o1 Preview", 128_000, False, False, True),
        ("openai", {"id": "o3-mini"}, "o3 Mini", 200_000, False, True, True),
        ("openai", {"id": "ft:gpt-4o-mini-2024-07-18:org::123"}, "GPT-4o Mini (2024-07-18)", 128_000, True, True, False),
        ("anthropic", {"id": "claude-3-5-haiku-20241022"}, "Claude 3.5 Haiku (2024-10-22)", 200_000, False, True, False),
        ("gemini", {"name": "models/gemini-1.5-pro"}, "Gemini 1.5 Pro", 2_097_152, True, True, False),
        ("custom", {"id": "nvidia/llama-3.3-nemotron-super-49b-v1"}, "Llama 3.3 Nemotron Super 49B V1", 131_072, False, True, True),
        ("custom", {"id": "accounts/fireworks/models/llama-v3p3-70b-instruct"}, "Llama 3.3 70B Instruct", 131_072, False, True, False),
        ("custom", {"id": "meta-llama/Meta-Llama-3.1-70B-Instruct"}, "Llama 3.1 70B Instruct", 131_072, False, True, False),
        ("custom", {"id": "llama3.2:latest"}, "Llama 3.2", 131_072, False, True, False),
        ("custom", {"id": "deepseek/deepseek-v3.2"}, "DeepSeek V3.2", 131_072, False, True, True),
        ("custom", {"id": "qwen/qwen3.5-72b"}, "Qwen 3.5 72B", 262_144, True, True, True),
        ("custom", {"id": "moonshotai/kimi-k2.5"}, "Kimi K2.5", 262_144, True, True, True),
        ("custom", {"id": "zai-org/glm-4.7"}, "GLM 4.7", 200_000, False, True, True),
        ("custom", {"id": "minimax/minimax-m2.5"}, "MiniMax M2.5", 204_800, False, True, True),
        ("custom", {"id": "x-ai/grok-4-fast"}, "Grok 4 Fast", 2_000_000, True, True, True),
    ]
    for provider, raw, exp_name, exp_ctx, exp_vis, exp_tools, exp_think in cases:
        enriched = enrich_discovered_model(provider, raw)
        assert enriched is not None, raw
        assert enriched["name"] == exp_name, raw
        assert enriched["context_window"] == exp_ctx, raw
        assert enriched["vision"] is exp_vis, raw
        assert enriched["tools"] is exp_tools, raw
        assert enriched["thinking"] is exp_think, raw

    # OpenRouter architecture.modality string + unknown model ID suffix heuristics
    or_vl = enrich_discovered_model("custom", {
        "id": "vendor/unknown-vision-128k",
        "architecture": {"modality": "text+image->text"},
    })
    assert or_vl["vision"] is True
    assert or_vl["context_window"] == 131_072
    assert resolve_known_metadata("acme-reasoner-64k")["thinking"] is True
    assert resolve_known_metadata("acme-reasoner-64k")["context_window"] == 65_536


@pytest.mark.asyncio
async def test_discover_models_handles_pagination_envelopes_capabilities_and_filtering():
    import json as _json
    from app.services.provider_connections import discover_models

    def make_client(pages):
        calls = []

        class FakeResponse:
            def __init__(self, payload, status=200):
                self._bytes = _json.dumps(payload).encode()
                self.status_code = status

            async def __aenter__(self):
                return self

            async def __aexit__(self, *args):
                return False

            async def aiter_bytes(self):
                yield self._bytes

        class FakeClient:
            def __init__(self, **kwargs):
                pass

            async def __aenter__(self):
                return self

            async def __aexit__(self, *args):
                return False

            def stream(self, method, url, **kwargs):
                calls.append((method, url, kwargs))
                return FakeResponse(pages.pop(0))

        return FakeClient, calls

    # 1. Gemini pagination + null supportedGenerationMethods safety
    gem_client, gem_calls = make_client([
        {
            "models": [
                {"name": "models/gemini-2.5-flash", "displayName": "Gemini 2.5 Flash", "inputTokenLimit": 1048576, "supportedGenerationMethods": ["generateContent"]},
                {"name": "models/embedding-001", "supportedGenerationMethods": None},
            ],
            "nextPageToken": "page-2",
        },
        {
            "models": [
                {"name": "models/gemini-2.5-pro", "displayName": "Gemini 2.5 Pro", "inputTokenLimit": 1048576, "supportedGenerationMethods": ["generateContent"], "thinking": True},
            ],
        },
    ])
    with patch("app.services.provider_connections.httpx.AsyncClient", gem_client):
        gem_models = await discover_models("gemini", "https://generativelanguage.googleapis.com/v1beta", "g-key")
    assert [m["id"] for m in gem_models] == ["gemini-2.5-flash", "gemini-2.5-pro"]
    assert gem_calls[0][2]["params"] == {"pageSize": 1000}
    assert gem_calls[1][2]["params"] == {"pageSize": 1000, "pageToken": "page-2"}

    # 2. Anthropic pagination + nested capabilities + max_input_tokens (ignores output max_tokens)
    ant_client, ant_calls = make_client([
        {
            "data": [
                {
                    "id": "claude-sonnet-4-6",
                    "display_name": "Claude Sonnet 4.6",
                    "max_input_tokens": 1_000_000,
                    "max_tokens": 64_000,
                    "capabilities": {"image_input": {"supported": True}, "thinking": {"supported": True}, "tool_use": {"supported": True}},
                }
            ],
            "has_more": True,
            "last_id": "claude-sonnet-4-6",
        },
        {
            "data": [
                {"id": "claude-3-5-haiku-20241022", "display_name": "Claude 3.5 Haiku", "max_tokens": 8192},
            ],
            "has_more": False,
        },
    ])
    with patch("app.services.provider_connections.httpx.AsyncClient", ant_client):
        ant_models = await discover_models("anthropic", "https://api.anthropic.com/v1", "a-key")
    assert ant_models[0]["context_window"] == 1_000_000
    assert ant_models[0]["vision"] is True and ant_models[0]["thinking"] is True and ant_models[0]["tools"] is True
    assert ant_models[1]["context_window"] == 200_000 and ant_models[1]["vision"] is False
    assert ant_calls[1][2]["params"] == {"limit": 1000, "after_id": "claude-sonnet-4-6"}

    # 3. Together top-level list + OpenAI non-chat filtering + Mistral fields
    together_client, _ = make_client([
        [{"id": "deepseek-ai/DeepSeek-R1", "context_length": 163840}],
    ])
    with patch("app.services.provider_connections.httpx.AsyncClient", together_client):
        together_models = await discover_models("custom", "https://api.together.xyz/v1", "t-key")
    assert together_models[0]["name"] == "Deepseek R1" or together_models[0]["name"] == "DeepSeek R1"
    assert together_models[0]["context_window"] == 163840 and together_models[0]["thinking"] is True

    oa_client, _ = make_client([{
        "data": [
            {"id": "gpt-4.1"},
            {"id": "text-embedding-3-large"},
            {"id": "whisper-1"},
            {"id": "gpt-image-1"},
        ],
    }])
    with patch("app.services.provider_connections.httpx.AsyncClient", oa_client):
        oa_models = await discover_models("openai", "https://api.openai.com/v1", "o-key")
    assert [m["id"] for m in oa_models] == ["gpt-4.1"]

    mistral_client, _ = make_client([{
        "data": [
            {"id": "magistral-medium-latest", "max_context_length": 128000, "max_images": 0, "reasoning_efforts": ["high"]},
            {"id": "mistral-embed", "capabilities": {"completion_chat": False}},
        ],
    }])
    with patch("app.services.provider_connections.httpx.AsyncClient", mistral_client):
        mistral_models = await discover_models("custom", "https://api.mistral.ai/v1", "m-key")
    assert len(mistral_models) == 1
    assert mistral_models[0]["thinking"] is True and mistral_models[0]["vision"] is False


@pytest.mark.asyncio
async def test_integrations_api_enriches_and_backfills_models(encrypted):
    owner = uuid.uuid4()
    active_user = SimpleNamespace(id=owner)
    rows = {}

    async def scalar(statement):
        params = statement.compile(dialect=postgresql.dialect()).params.values()
        return next((row for row in rows.values() if row.id in params and row.user_id in params), None)

    db = SimpleNamespace(
        scalar=scalar,
        scalars=AsyncMock(side_effect=lambda *_: [r for r in rows.values() if r.user_id == active_user.id]),
        add=Mock(side_effect=lambda row: rows.update({row.id: row})),
        commit=AsyncMock(), execute=AsyncMock(), get=AsyncMock(return_value=None),
    )

    with patch.dict(app.dependency_overrides, {
        get_current_user: lambda: active_user,
        get_db: lambda: db,
    }), patch("app.api.integrations.discover_models", new=AsyncMock(return_value=[])):
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            created = await client.post("/api/integrations", json={
                "provider": "openai",
                "name": "OpenAI",
                "api_key": "sk-test",
                "models": [{"id": "o3-mini"}],
            })
            assert created.status_code == 201
            model = created.json()["models"][0]
            assert model["name"] == "o3 Mini"
            assert model["context_window"] == 200_000
            assert model["vision"] is False and model["tools"] is True and model["thinking"] is True

            # PUT /models backfills omitted metadata while respecting explicit overrides
            updated = await client.put(f"/api/integrations/{created.json()['id']}/models", json={
                "models": [{"id": "gpt-4.1", "vision": False}],
            })
            assert updated.status_code == 200
            saved = updated.json()["models"][0]
            assert saved["name"] == "GPT-4.1"
            assert saved["context_window"] == 1_047_576
            assert saved["vision"] is False and saved["tools"] is True and saved["thinking"] is False


def test_openai_compatible_catalogs_drop_non_chat_models_by_id():
    from app.services.provider_connections import _is_chat_model

    for model_id in ("nvidia/nv-embedqa-e5-v5", "nvidia/llama-3.2-nv-rerankqa-1b-v2",
                     "meta/llama-guard-4-12b", "nvidia/parakeet-ctc-1.1b-asr"):
        assert not _is_chat_model("custom", {"id": model_id, "object": "model"})
    for model_id in ("meta/llama-3.3-70b-instruct", "nvidia/cosmos-reason1-7b",
                     "nvidia/llama-3.1-nemotron-nano-vl-8b-v1"):
        assert _is_chat_model("custom", {"id": model_id, "object": "model"})
