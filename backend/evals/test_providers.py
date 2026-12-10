import asyncio
import json

import pytest
from unittest.mock import patch
from app.providers import (
    LLMProviderRegistry,
    GeminiProvider,
    OpenAICompatibleProvider,
    LLMToolDeclaration,
    LLMMessage,
    Role,
    get_available_models,
    find_model_spec
)

def test_tool_declaration_schema_translation():
    tool = LLMToolDeclaration(
        name="calculator",
        description="Evaluates math expressions",
        parameters={
            "type": "OBJECT",
            "properties": {
                "expression": {"type": "STRING", "description": "Math expression"}
            },
            "required": ["expression"]
        }
    )

    # Gemini schema translation
    gemini_schema = tool.to_gemini_schema()
    assert gemini_schema["name"] == "calculator"
    assert gemini_schema["parameters"]["type"] == "OBJECT"
    assert gemini_schema["parameters"]["properties"]["expression"]["type"] == "STRING"

    # OpenAI schema translation
    openai_schema = tool.to_openai_schema()
    assert openai_schema["type"] == "function"
    assert openai_schema["function"]["name"] == "calculator"
    assert openai_schema["function"]["parameters"]["type"] == "object"
    assert openai_schema["function"]["parameters"]["properties"]["expression"]["type"] == "string"

def test_provider_registry_resolution():
    # Resolves Gemini provider
    gemini_p = LLMProviderRegistry.get_provider("gemini-3.5-flash-lite")
    assert isinstance(gemini_p, GeminiProvider)
    assert gemini_p.model_name == "gemini-3.5-flash-lite"

    # Resolves NVIDIA NIM provider with OpenAICompatibleProvider
    nim_p = LLMProviderRegistry.get_provider("nim-llama-3.3-70b")
    assert isinstance(nim_p, OpenAICompatibleProvider)
    assert nim_p.model_name == "meta/llama-3.3-70b-instruct"
    assert "nvidia.com" in nim_p.base_url

def test_model_capabilities():
    gemini_spec = find_model_spec("gemini-3.5-flash-lite")
    assert gemini_spec is not None
    assert gemini_spec.supports_vision is True
    assert gemini_spec.supports_tools is True

    llama_spec = find_model_spec("nim-llama-3.3-70b")
    assert llama_spec is not None
    assert llama_spec.supports_vision is False
    assert llama_spec.supports_tools is True

    nemotron_spec = find_model_spec("nvidia-nemotron-3.5-super-vl-120b")
    assert nemotron_spec is not None
    assert nemotron_spec.supports_vision is True
    assert nemotron_spec.supports_tools is True

def test_hybrid_env_model_activation():
    # 1. NVIDIA key is set, but NVIDIA_MODEL is not -> zero NVIDIA models appear!
    with patch("app.core.config.settings.NVIDIA_API_KEY", "test-nvidia-key"), \
         patch("app.core.config.settings.NVIDIA_MODEL", None):
        models = get_available_models()
        ids = [m.id for m in models]
        assert not any("nim-" in m_id for m_id in ids)

    # 2. Both NVIDIA key and NVIDIA_MODEL are set -> only the specified model appears!
    with patch("app.core.config.settings.NVIDIA_API_KEY", "test-nvidia-key"), \
         patch("app.core.config.settings.NVIDIA_MODEL", "meta/llama-3.3-70b-instruct"):
        models = get_available_models()
        ids = [m.id for m in models]
        assert "nim-llama-3.3-70b" in ids
        assert "nim-mistral-large-2" not in ids

    # 3. Comma-separated list in .env activates multiple explicit models
    with patch("app.core.config.settings.NVIDIA_API_KEY", "test-nvidia-key"), \
         patch("app.core.config.settings.NVIDIA_MODEL", "meta/llama-3.3-70b-instruct,nvidia/nemotron-3.5-super-vl-120b-a12b"):
        models = get_available_models()
        ids = [m.id for m in models]
        assert "nim-llama-3.3-70b" in ids
        assert "nvidia-nemotron-3.5-super-vl-120b" in ids
        assert "nim-mistral-large-2" not in ids

    # 4. Custom model slug not in catalog dynamically creates spec
    with patch("app.core.config.settings.NVIDIA_API_KEY", "test-nvidia-key"), \
         patch("app.core.config.settings.NVIDIA_MODEL", "qwen/qwen2.5-72b-instruct"):
        models = get_available_models()
        qwen = next((m for m in models if "qwen" in m.id), None)
        assert qwen is not None
        assert qwen.model_name == "qwen/qwen2.5-72b-instruct"
        assert qwen.provider == "nvidia"
        assert qwen.supports_tools is True


def test_build_gemini_contents_never_ends_with_model_turn():
    from app.providers.gemini_provider import build_gemini_contents

    # 1. Empty/whitespace trailing user turn after a model turn gets a non-empty fallback
    contents_empty_user = build_gemini_contents([
        LLMMessage(role=Role.USER, content="Hi"),
        LLMMessage(role=Role.ASSISTANT, content="Hello!"),
        LLMMessage(role=Role.USER, content="   "),
    ])
    assert contents_empty_user[-1].role == "user"
    assert contents_empty_user[-1].parts[0].text == "Continue."

    # 2. Messages ending with an assistant turn get a synthetic user turn appended
    contents_ending_model = build_gemini_contents([
        LLMMessage(role=Role.USER, content="Hi"),
        LLMMessage(role=Role.ASSISTANT, content="Hello!"),
    ])
    assert contents_ending_model[-1].role == "user"
    assert contents_ending_model[-1].parts[0].text == "Continue."

    # 3. Image-only user turn omits empty text part while remaining role="user"
    contents_image_only = build_gemini_contents([
        LLMMessage(role=Role.USER, content="", attachments=[{"bytes": b"png", "mime_type": "image/png"}]),
    ])
    assert contents_image_only[-1].role == "user"
    assert len(contents_image_only[-1].parts) == 1
    assert contents_image_only[-1].parts[0].inline_data is not None

    # 4. Tool response after assistant turn maps to role="user"
    contents_tool = build_gemini_contents([
        LLMMessage(role=Role.USER, content="What time is it?"),
        LLMMessage(role=Role.ASSISTANT, content=""),
        LLMMessage(role=Role.TOOL, name="clock", content='{"time": "12:00"}'),
    ])
    assert contents_tool[-1].role == "user"
    assert contents_tool[-1].parts[0].function_response.name == "clock"

def test_thinking_modes():
    from app.providers.models import normalize_thinking
    from app.providers.catalog import ModelSpec

    assert normalize_thinking("Deep") == "deep"
    assert normalize_thinking(None) == "balanced"
    assert normalize_thinking("max") == "balanced"

    # Gemini and Nemotron accept a thinking mode; other models don't.
    assert find_model_spec("gemini-3.5-flash-lite").supports_thinking is True
    assert find_model_spec("nvidia-nemotron-3.5-super-vl-120b").supports_thinking is True
    assert find_model_spec("gpt-4o").supports_thinking is False
    custom = ModelSpec(id="x", name="x", provider="nvidia", model_name="nvidia/nemotron-x",
                       description="", context_window=1, supports_vision=False, supports_tools=False)
    assert custom.supports_thinking is True

    p = LLMProviderRegistry.get_provider("nvidia-nemotron-3.5-super-vl-120b", thinking="fast")
    assert p.supports_thinking is True and p.thinking == "fast"
    p = LLMProviderRegistry.get_provider("gpt-4o", thinking="deep")
    assert p.supports_thinking is False


def _make_mock_stream_client(sse_lines, requests=None):
    class _MockResponse:
        status_code = 200

        async def aiter_lines(self):
            if callable(sse_lines):
                async for line in sse_lines():
                    yield line
                return
            for line in sse_lines:
                yield line

    class _MockStreamCtx:
        async def __aenter__(self):
            return _MockResponse()

        async def __aexit__(self, exc_type, exc, tb):
            return False

    class _MockClient:
        def __init__(self, *args, **kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, exc_type, exc, tb):
            return False

        def stream(self, *args, **kwargs):
            if requests is not None:
                requests.append(kwargs["json"])
            return _MockStreamCtx()

    return _MockClient


@pytest.mark.asyncio
async def test_openai_provider_pairs_assistant_tool_calls_and_tool_results():
    requests = []
    provider = OpenAICompatibleProvider("aicredits-claude-test", "claude-test")
    messages = [
        LLMMessage(role=Role.USER, content="What is 6 times 7?"),
        LLMMessage(role=Role.ASSISTANT, content="", tool_calls=[
            {"id": "c1", "name": "calculator", "args": {"expression": "6 * 7"}},
        ]),
        LLMMessage(role=Role.TOOL, content="42", name="calculator", tool_call_id="c1"),
    ]
    with patch("app.providers.openai_provider.httpx.AsyncClient",
               _make_mock_stream_client(["data: [DONE]"], requests)):
        async for _ in provider.stream_chat(messages, "System prompt"):
            pass

    assistant, result = requests[0]["messages"][-2:]
    call, = assistant["tool_calls"]
    assert call["type"] == "function"
    assert call["function"]["name"] == "calculator"
    assert json.loads(call["function"]["arguments"]) == {"expression": "6 * 7"}
    assert result["role"] == "tool"
    assert result["tool_call_id"] == call["id"] == "c1"


@pytest.mark.asyncio
async def test_openai_provider_reports_in_stream_errors(caplog):
    from app.providers.models import LLMChunkType

    provider = OpenAICompatibleProvider(
        "aicredits-claude-test", "claude-test", api_key="test-secret",
        base_url="https://api.aicredits.in/v1",
    )
    lines = ['data: {"error":{"code":"insufficient_quota","message":"Upstream stopped, key test-secret"}}', "data: [DONE]"]
    with patch("app.providers.openai_provider.httpx.AsyncClient", _make_mock_stream_client(lines)):
        chunks = [chunk async for chunk in provider.stream_chat([], "System prompt")]

    assert [chunk.type for chunk in chunks] == [LLMChunkType.ERROR]
    assert chunks[0].error == "The provider interrupted the response."
    assert "provider=aicredits operation=chat reason=quota_exceeded model=claude-test" in caplog.text
    assert "test-secret" not in caplog.text
    assert "Upstream stopped" not in caplog.text


@pytest.mark.asyncio
async def test_openai_provider_times_out_on_keepalives_without_progress(caplog):
    from app.providers.models import LLMChunkType

    async def keepalives():
        while True:
            await asyncio.sleep(0)
            yield ": keepalive"

    async def collect():
        provider = OpenAICompatibleProvider("aicredits-claude-test", "claude-test")
        return [chunk async for chunk in provider.stream_chat([], "System prompt")]

    with patch("app.providers.openai_provider.httpx.AsyncClient", _make_mock_stream_client(keepalives)), \
         patch("app.providers.openai_provider.STREAM_PROGRESS_TIMEOUT_SECONDS", 0.01):
        chunks = await asyncio.wait_for(collect(), timeout=1)

    assert [chunk.type for chunk in chunks] == [LLMChunkType.ERROR]
    assert "timed out" in chunks[0].error
    assert "reason=timeout" in caplog.text


@pytest.mark.asyncio
async def test_openai_provider_handles_explicit_null_sse_fields():
    from app.providers.models import LLMChunkType

    sse_lines = [
        'data: {"id":"1","choices":[{"index":0,"delta":{"role":"assistant","content":"","reasoning_content":null,"tool_calls":null},"finish_reason":null}],"usage":null}',
        'data: {"id":"2","choices":[{"index":0,"delta":null,"finish_reason":null}],"usage":null}',
        'data: {"id":"3","choices":[{"index":0,"delta":{"role":"assistant","content":"Hi","reasoning_content":null,"tool_calls":null},"finish_reason":"stop"}],"usage":null}',
        'data: {"id":"4","choices":null,"usage":{"prompt_tokens":5,"completion_tokens":1,"total_tokens":6}}',
        "data: [DONE]",
    ]

    provider = OpenAICompatibleProvider(
        model_id="openai-deepseek-deepseek-v4.1-flash-1017",
        model_name="deepseek/deepseek-v4.1-flash-1017",
        api_key="test-key",
        base_url="https://example.com/v1",
    )

    with patch("app.providers.openai_provider.httpx.AsyncClient", _make_mock_stream_client(sse_lines)):
        chunks = [c async for c in provider.stream_chat([LLMMessage(role=Role.USER, content="hi")], "")]

    assert not any(c.type == LLMChunkType.ERROR for c in chunks)
    tokens = [c.text for c in chunks if c.type == LLMChunkType.TOKEN]
    assert tokens == ["Hi"]
    usage_chunks = [c.usage for c in chunks if c.type == LLMChunkType.USAGE]
    assert len(usage_chunks) == 1
    assert usage_chunks[0]["total_tokens"] == 6
    assert chunks[-1].type == LLMChunkType.DONE


@pytest.mark.asyncio
async def test_openai_provider_handles_omitted_optional_sse_fields():
    from app.providers.models import LLMChunkType

    sse_lines = [
        'data: {"id":"1","choices":[{"index":0,"delta":{"content":"Hello","role":"assistant"},"finish_reason":null}]}',
        'data: {"id":"2","choices":[],"usage":{"prompt_tokens":10,"completion_tokens":1,"total_tokens":11}}',
        "data: [DONE]",
    ]

    provider = OpenAICompatibleProvider(
        model_id="nvidia-nemotron-3.5-super-vl-120b",
        model_name="nvidia/nemotron-3.5-super-vl-120b-a12b",
        api_key="test-key",
        base_url="https://integrate.api.nvidia.com/v1",
    )

    with patch("app.providers.openai_provider.httpx.AsyncClient", _make_mock_stream_client(sse_lines)):
        chunks = [c async for c in provider.stream_chat([LLMMessage(role=Role.USER, content="hi")], "")]

    assert not any(c.type == LLMChunkType.ERROR for c in chunks)
    assert [c.text for c in chunks if c.type == LLMChunkType.TOKEN] == ["Hello"]
    assert [c.usage for c in chunks if c.type == LLMChunkType.USAGE][0]["total_tokens"] == 11
    assert chunks[-1].type == LLMChunkType.DONE


@pytest.mark.asyncio
async def test_openai_provider_handles_tool_calls_with_partial_null_fields():
    from app.providers.models import LLMChunkType

    sse_lines = [
        'data: {"id":"1","choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"call_abc","function":{"name":"calc","arguments":"{\\"x\\":"}}]}}]}',
        'data: {"id":"2","choices":[{"index":0,"delta":{"tool_calls":[{"index":null,"id":null,"function":null}]}}]}',
        'data: {"id":"3","choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":null,"function":{"name":null,"arguments":"42}"}}]}}]}',
        "data: [DONE]",
    ]

    provider = OpenAICompatibleProvider(
        model_id="test-model",
        model_name="test-model",
        api_key="test-key",
        base_url="https://example.com/v1",
    )

    with patch("app.providers.openai_provider.httpx.AsyncClient", _make_mock_stream_client(sse_lines)):
        chunks = [c async for c in provider.stream_chat([LLMMessage(role=Role.USER, content="calc")], "")]

    assert not any(c.type == LLMChunkType.ERROR for c in chunks)
    tool_chunks = [c for c in chunks if c.type == LLMChunkType.TOOL_CALL]
    assert len(tool_chunks) == 1
    assert tool_chunks[0].tool_call == {"id": "call_abc", "name": "calc", "args": {"x": 42}}
    assert chunks[-1].type == LLMChunkType.DONE


@pytest.mark.asyncio
@pytest.mark.parametrize("name_chunks", [
    ["search_web"] * 13,
    ["search_web"] * 21,
    ["search_", "web"],
    ["search_", "web", "search_web"],
])
async def test_openai_provider_keeps_one_name_for_each_streamed_tool_call(name_chunks):
    from app.providers.models import LLMChunkType

    declared = LLMToolDeclaration(name="search_web", description="Search", parameters={"type": "object"})
    parts = ['{"query":', '"cricket score"}']
    frames = [
        "data: " + json.dumps({"choices": [{"delta": {"tool_calls": [{
            "index": 0,
            "id": "search-id",
            "function": {"name": name, "arguments": parts[i] if i < len(parts) else ""},
        }]}}]})
        for i, name in enumerate(name_chunks)
    ]
    provider = OpenAICompatibleProvider("aicredits-haiku-test", "haiku-test")
    with patch("app.providers.openai_provider.httpx.AsyncClient", _make_mock_stream_client(frames + ["data: [DONE]"])):
        chunks = [chunk async for chunk in provider.stream_chat([], "", tools=[declared])]

    call, = [chunk.tool_call for chunk in chunks if chunk.type == LLMChunkType.TOOL_CALL]
    assert call == {"id": "search-id", "name": "search_web", "args": {"query": "cricket score"}}


def test_aicredits_catalog_and_registry_resolution():
    with patch("app.core.config.settings.AICREDITS_API_KEY", "test-aicredits-key"), \
         patch("app.core.config.settings.AICREDITS_BASE_URL", "https://api.aicredits.in/v1"), \
         patch("app.core.config.settings.AICREDITS_MODEL", "anthropic/claude-fable-5.2,deepseek/deepseek-v4-pro,openai/gpt-oss-120b,z-ai/glm-5.4"):
        models = get_available_models()
        by_id = {m.id: m for m in models}

        assert "aicredits-anthropic-claude-fable-5.2" in by_id
        fable = by_id["aicredits-anthropic-claude-fable-5.2"]
        assert fable.provider == "aicredits"
        assert fable.context_window == 1048576
        assert fable.supports_vision is True
        assert fable.supports_tools is True
        assert fable.supports_thinking is False

        v4_pro = by_id["aicredits-deepseek-deepseek-v4-pro"]
        assert v4_pro.supports_vision is False
        assert v4_pro.context_window == 1048576

        gpt_oss = by_id["aicredits-openai-gpt-oss-120b"]
        assert gpt_oss.supports_vision is False
        assert gpt_oss.context_window == 131072

        glm = by_id["aicredits-z-ai-glm-5.4"]
        assert glm.supports_vision is True
        assert glm.supports_tools is True

        p = LLMProviderRegistry.get_provider("aicredits-anthropic-claude-fable-5.2")
        assert isinstance(p, OpenAICompatibleProvider)
        assert p.model_name == "anthropic/claude-fable-5.2"
        assert p.base_url == "https://api.aicredits.in/v1"
        assert p.api_key == "test-aicredits-key"


@pytest.mark.asyncio
@pytest.mark.parametrize("model_id, expected_cache", [
    ("aicredits-anthropic-claude-haiku-5.5", True),
    ("aicredits-anthropic-claude-sonnet-5.5", True),
    ("aicredits-deepseek-deepseek-v4-pro", "omitted"),
    ("gpt-4o", "omitted"),
])
async def test_prompt_cache_opt_in_only_sent_to_aicredits_claude(model_id, expected_cache):
    provider = LLMProviderRegistry.get_provider(model_id)
    requests = []
    mock_client = _make_mock_stream_client(["data: [DONE]"], requests)
    messages = [LLMMessage(role=Role.USER, content="Hello")]
    with patch("app.providers.openai_provider.httpx.AsyncClient", mock_client):
        _ = [chunk async for chunk in provider.stream_chat(messages, "System instructions")]

    payload, = requests
    assert payload.get("cache", "omitted") == expected_cache


@pytest.mark.asyncio
@pytest.mark.parametrize("adapter", ["openai", "anthropic", "gemini"])
async def test_provider_http_errors_log_safe_status_and_model(adapter, caplog):
    from types import SimpleNamespace

    import httpx

    from app.providers.anthropic_provider import AnthropicProvider
    from app.providers.models import LLMChunkType

    class Rejected:
        status_code = 429

        async def __aenter__(self):
            return self

        async def __aexit__(self, *exc):
            pass

        async def aread(self):
            return b"Upstream body contains secret-token"

    provider_classes = {
        "openai": OpenAICompatibleProvider, "anthropic": AnthropicProvider, "gemini": GeminiProvider,
    }
    provider = provider_classes[adapter]("test", "model-test", "secret-token", f"https://api.{adapter}.com/v1")
    if adapter == "gemini":
        from unittest.mock import AsyncMock

        class RateLimit(Exception):
            code = 429

        models = SimpleNamespace(generate_content_stream=AsyncMock(side_effect=RateLimit("secret-token")))
        provider.client = SimpleNamespace(aio=SimpleNamespace(models=models))
        chunks = [chunk async for chunk in provider.stream_chat([], "")]
    else:
        class Client(Rejected):
            def __init__(self, **kwargs):
                pass

            def stream(self, *args, **kwargs):
                return Rejected()

        with patch.object(httpx, "AsyncClient", Client):
            chunks = [chunk async for chunk in provider.stream_chat([], "")]

    assert [chunk.type for chunk in chunks] == [LLMChunkType.ERROR]
    assert chunks[0].error == "The provider rate limit was reached. Try again shortly. (HTTP 429)"
    assert f"provider={adapter} operation=chat reason=rate_limited model=model-test http_status=429" in caplog.text
    assert "secret-token" not in caplog.text
