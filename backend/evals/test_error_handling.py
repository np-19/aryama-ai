"""Tests for structured provider errors, redaction, X-Request-ID, and OpenAI 400 tool fallback."""
import json
from unittest.mock import patch
import httpx
import pytest
from starlette.testclient import TestClient

from app.main import app
from app.providers.error_logging import (
    ProviderError,
    classify_http_status,
    classify_stream_error_payload,
    format_error,
    redact_text,
)
from app.providers.models import LLMChunkType, LLMMessage, LLMToolDeclaration, Role
from app.providers.openai_provider import OpenAICompatibleProvider


def test_redact_text_and_format_error_strip_secrets():
    secret = "super-secret-api-key-999"
    cleaned = redact_text(
        f"Failed with {secret} and Bearer abcdefghijklmnop and AIzaSyD1234567890123456789012345",
        300,
        secret,
    )
    assert secret not in cleaned
    assert "abcdefghijklmnop" not in cleaned
    assert "AIzaSyD" not in cleaned
    assert "[redacted]" in cleaned
    assert "[redacted-key]" in cleaned

    formatted = format_error(RuntimeError(f"boom {secret}"), secret)
    assert secret not in formatted
    assert "[redacted]" in formatted


def test_classify_http_status_and_stream_error():
    reason, retryable, _ = classify_http_status(401)
    assert reason == "authentication_failed"
    assert retryable is False

    reason, retryable, _ = classify_http_status(429, "insufficient_quota")
    assert reason == "quota_exceeded"
    assert retryable is True

    err = classify_stream_error_payload(
        {"type": "error", "error": {"type": "overloaded_error", "message": "Overloaded"}},
        provider="anthropic",
        operation="chat",
    )
    assert isinstance(err, ProviderError)
    assert err.reason == "overloaded"
    assert err.retryable is True


def test_request_id_header_and_500_body():
    client = TestClient(app, raise_server_exceptions=False)
    res = client.get("/health", headers={"X-Request-ID": "req-py-test-123"})
    assert res.status_code == 200
    assert res.headers.get("X-Request-ID") == "req-py-test-123"

    res_auto = client.get("/health")
    assert res_auto.status_code == 200
    assert res_auto.headers.get("X-Request-ID")


@pytest.mark.asyncio
async def test_openai_strips_tools_on_400_and_retries():
    seen_payloads = []

    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content.decode("utf-8"))
        seen_payloads.append(body)
        if "tools" in body:
            return httpx.Response(
                400,
                json={"error": {"message": "This model does not support tools or function calling."}},
            )
        sse = (
            'data: {"choices":[{"delta":{"content":"Fallback ok"},"finish_reason":null}]}\n\n'
            'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n'
            'data: [DONE]\n\n'
        )
        return httpx.Response(200, text=sse, headers={"content-type": "text/event-stream"})

    transport = httpx.MockTransport(handler)
    orig_async_client = httpx.AsyncClient

    def patched_client(*args, **kwargs):
        kwargs["transport"] = transport
        return orig_async_client(*args, **kwargs)

    provider = OpenAICompatibleProvider("test-model", "test-model", api_key="sk-test-1234567890123456")
    tool = LLMToolDeclaration(
        name="calculator",
        description="Math",
        parameters={"type": "OBJECT", "properties": {"expression": {"type": "STRING"}}, "required": ["expression"]},
    )
    with patch("app.providers.openai_provider.httpx.AsyncClient", side_effect=patched_client):
        chunks = [
            c async for c in provider.stream_chat(
                [LLMMessage(role=Role.USER, content="2+2")],
                system_instruction="Be concise",
                tools=[tool],
            )
        ]

    assert len(seen_payloads) == 2
    assert "tools" in seen_payloads[0]
    assert "tools" not in seen_payloads[1]
    assert any(c.type == LLMChunkType.TOKEN and c.text == "Fallback ok" for c in chunks)
