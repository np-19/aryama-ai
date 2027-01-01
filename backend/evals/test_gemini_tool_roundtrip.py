"""Gemini requires the original function-part signature in a follow-up request."""
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

from google.genai import types

from app.providers.gemini_provider import GeminiProvider, build_gemini_contents
from app.providers.models import LLMMessage, LLMChunkType, Role


async def test_signed_parallel_calls_and_matching_responses():
    signed = types.Part.from_function_call(name="remember_fact", args={"fact": "Example"})
    signed.thought_signature = b"opaque-signature"
    signed.function_call.id = "provider-1"
    unsigned = types.Part.from_function_call(name="search_memories", args={"query": "Example"})
    unsigned.function_call.id = "provider-2"

    async def response(**kwargs):
        async def stream():
            yield SimpleNamespace(candidates=[SimpleNamespace(
                finish_reason=None, content=types.Content(role="model", parts=[signed, unsigned])
            )])
        return stream()

    provider = object.__new__(GeminiProvider)
    provider.model_name = "gemini-test"
    provider.supports_thinking = False
    client = MagicMock()
    client.__enter__.return_value.aio.__aenter__.return_value = SimpleNamespace(
        models=SimpleNamespace(generate_content_stream=response),
    )
    provider._create_client = lambda: client
    calls = [chunk.tool_call async for chunk in provider.stream_chat([], "Test")
             if chunk.type == LLMChunkType.TOOL_CALL]
    for i, call in enumerate(calls):
        call["id"] = f"local-{i}"
    contents = build_gemini_contents([
        LLMMessage(role=Role.USER, content="Remember the example."),
        LLMMessage(role=Role.ASSISTANT, content="", tool_calls=calls),
        *(LLMMessage(role=Role.TOOL, name=call["name"], tool_call_id=call["id"], content="ok")
          for call in calls),
    ])
    assert [p.thought_signature for p in contents[1].parts] == [b"opaque-signature", None]
    assert [p.function_call.id for p in contents[1].parts] == ["provider-1", "provider-2"]
    assert [p.function_response.id for p in contents[2].parts] == ["provider-1", "provider-2"]


async def test_gemini_retries_startup_without_replaying_a_partial_stream(monkeypatch):
    class Unavailable(Exception):
        code = 503

    calls = 0
    sleep = AsyncMock()
    monkeypatch.setattr("app.providers.gemini_provider.asyncio.sleep", sleep)
    monkeypatch.setattr("app.core.retry.random.random", lambda: 0.5)

    async def response(**kwargs):
        nonlocal calls
        calls += 1
        if calls == 1:
            raise Unavailable()

        async def stream():
            if calls == 2:
                raise Unavailable()
            yield SimpleNamespace(candidates=[SimpleNamespace(
                finish_reason=None, content=types.Content(role="model", parts=[types.Part.from_text(text="partial")]),
            )])
            raise Unavailable()

        return stream()

    provider = object.__new__(GeminiProvider)
    provider.model_name = "gemini-test"
    provider.api_key = None
    provider.supports_thinking = False
    client = MagicMock()
    client.__enter__.return_value.aio.__aenter__.return_value = SimpleNamespace(
        models=SimpleNamespace(generate_content_stream=response),
    )
    provider._create_client = lambda: client
    chunks = [chunk async for chunk in provider.stream_chat([], "Test")]
    assert [chunk.type for chunk in chunks] == [LLMChunkType.TOKEN, LLMChunkType.ERROR]
    assert calls == 3
    assert [call.args[0] for call in sleep.await_args_list] == [0.375, 0.75]


async def test_gemini_closes_stream_and_client_when_consumer_stops():
    closed = []

    async def response(**kwargs):
        async def stream():
            try:
                yield SimpleNamespace(candidates=[SimpleNamespace(
                    content=types.Content(role="model", parts=[types.Part.from_text(text="partial")]),
                )])
            finally:
                closed.append("stream")
        return stream()

    provider = object.__new__(GeminiProvider)
    provider.model_name = "gemini-test"
    provider.supports_thinking = False
    client = MagicMock()
    aio = client.__enter__.return_value.aio
    aio.__aenter__.return_value = SimpleNamespace(models=SimpleNamespace(generate_content_stream=response))
    aio.__aexit__.side_effect = lambda *_: closed.append("client")
    provider._create_client = lambda: client
    stream = provider.stream_chat([], "Test")
    assert (await anext(stream)).text == "partial"
    await stream.aclose()
    assert closed == ["stream", "client"]
    client.__exit__.assert_called_once()
