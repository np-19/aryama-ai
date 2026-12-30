"""Native Anthropic Messages streaming adapter."""
import base64
import json

import httpx

from app.providers.base import BaseLLMProvider
from app.providers.error_logging import (
    classify_http_status, classify_stream_error_payload, extract_error_fields,
    log_provider_failure,
)
from app.providers.models import LLMChunk, LLMChunkType, Role


class AnthropicProvider(BaseLLMProvider):
    async def stream_chat(self, messages, system_instruction, tools=None, temperature=0.2):
        diagnostic = {"model": self.model_name, "secret": self.api_key}
        conversation = []
        for message in messages:
            blocks = []
            role = "assistant" if message.role == Role.ASSISTANT else "user"
            if message.role == Role.TOOL:
                blocks.append({"type": "tool_result", "tool_use_id": message.tool_call_id, "content": message.content})
            else:
                attachments = message.attachments or ([{
                    "bytes": message.image_bytes, "mime_type": message.image_mime,
                }] if message.image_bytes else [])
                for attachment in attachments:
                    blocks.append({"type": "image", "source": {
                        "type": "base64", "media_type": attachment["mime_type"],
                        "data": base64.b64encode(attachment["bytes"]).decode(),
                    }})
                if message.content:
                    blocks.append({"type": "text", "text": message.content})
                blocks.extend({
                    "type": "tool_use", "id": call["id"], "name": call["name"], "input": call["args"],
                } for call in message.tool_calls)
            if blocks:
                if conversation and conversation[-1]["role"] == role:
                    conversation[-1]["content"].extend(blocks)
                else:
                    conversation.append({"role": role, "content": blocks})

        payload = {
            "model": self.model_name, "messages": conversation, "stream": True,
            "max_tokens": 8192, "temperature": temperature,
            "cache_control": {"type": "ephemeral"},
        }
        if system_instruction:
            payload["system"] = system_instruction
        if tools:
            payload["tools"] = [{
                "name": tool.name, "description": tool.description,
                "input_schema": tool.to_openai_schema()["function"]["parameters"],
            } for tool in tools]

        usage = {}
        calls = {}
        finish_reason = None
        try:
            endpoint = (self.base_url or "https://api.anthropic.com/v1").rstrip("/") + "/messages"
            async with httpx.AsyncClient(timeout=httpx.Timeout(120.0, connect=15.0), trust_env=False) as client:
                async with client.stream(
                    "POST", endpoint, json=payload,
                    headers={"x-api-key": self.api_key, "anthropic-version": "2023-06-01"},
                ) as response:
                    if response.status_code != 200:
                        raw_err = (await response.aread()).decode("utf-8", errors="replace")[:16384]
                        code, detail = extract_error_fields(raw_err)
                        reason, retryable, user_msg = classify_http_status(response.status_code, code)
                        log_provider_failure(
                            "anthropic", "chat", status=response.status_code, reason=reason,
                            detail=detail, **diagnostic,
                        )
                        yield LLMChunk(type=LLMChunkType.ERROR, error=user_msg, error_code=reason, retryable=retryable)
                        return
                    async for line in response.aiter_lines():
                        if not line.startswith("data:"):
                            continue
                        event = json.loads(line[5:])
                        kind = event.get("type")
                        index = event.get("index")
                        if kind == "message_start":
                            usage.update(event["message"].get("usage", {}))
                        elif kind == "content_block_start":
                            block = event["content_block"]
                            if block["type"] == "tool_use":
                                calls[index] = (block, [])
                            elif block["type"] == "text" and block.get("text"):
                                yield LLMChunk(type=LLMChunkType.TOKEN, text=block["text"])
                        elif kind == "content_block_delta":
                            delta = event["delta"]
                            if delta["type"] == "text_delta" and delta.get("text"):
                                yield LLMChunk(type=LLMChunkType.TOKEN, text=delta["text"])
                            elif delta["type"] == "input_json_delta" and index in calls:
                                calls[index][1].append(delta["partial_json"])
                        elif kind == "content_block_stop" and index in calls:
                            block, parts = calls.pop(index)
                            yield LLMChunk(type=LLMChunkType.TOOL_CALL, tool_call={
                                "id": block["id"], "name": block["name"],
                                "args": json.loads("".join(parts)) if parts else block["input"],
                            })
                        elif kind == "message_delta":
                            usage.update(event.get("usage", {}))
                            if event["delta"].get("stop_reason") == "max_tokens":
                                finish_reason = "length"
                        elif kind == "error":
                            err = classify_stream_error_payload(
                                event.get("error") or event,
                                provider="anthropic", operation="chat", **diagnostic,
                            )
                            log_provider_failure(
                                "anthropic", "chat", reason=err.reason, status=err.http_status,
                                detail=err.upstream_detail, **diagnostic,
                            )
                            yield LLMChunk(
                                type=LLMChunkType.ERROR,
                                error=err.user_message,
                                error_code=err.reason,
                                retryable=err.retryable,
                            )
                            return
                        elif kind == "message_stop":
                            break
                    else:
                        log_provider_failure("anthropic", "chat", reason="incomplete_stream", **diagnostic)
                        yield LLMChunk(
                            type=LLMChunkType.ERROR,
                            error="The model provider closed the connection before completing the response.",
                            error_code="incomplete_stream",
                            retryable=True,
                        )
                        return
        except httpx.TimeoutException as error:
            log_provider_failure("anthropic", "chat", reason="timeout", error=error, **diagnostic)
            yield LLMChunk(
                type=LLMChunkType.ERROR,
                error="The model request timed out.",
                error_code="timeout",
                retryable=True,
            )
            return
        except (httpx.HTTPError, ValueError, KeyError, TypeError) as error:
            log_provider_failure("anthropic", "chat", reason="network_error", error=error, **diagnostic)
            yield LLMChunk(
                type=LLMChunkType.ERROR,
                error="Could not complete the Anthropic response.",
                error_code="network_error",
                retryable=True,
            )
            return
        if usage:
            cached = usage.get("cache_read_input_tokens") or 0
            written = usage.get("cache_creation_input_tokens") or 0
            input_tokens = (usage.get("input_tokens") or 0) + cached + written
            output_tokens = usage.get("output_tokens") or 0
            yield LLMChunk(type=LLMChunkType.USAGE, usage={
                "input_tokens": input_tokens, "output_tokens": output_tokens,
                "cached_tokens": cached, "cache_write_tokens": written,
                "total_tokens": input_tokens + output_tokens,
            })
        yield LLMChunk(type=LLMChunkType.DONE, finish_reason=finish_reason)
