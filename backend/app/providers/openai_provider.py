import asyncio
import json
import base64
import re
from typing import AsyncGenerator, List, Optional, Dict, Any
import httpx

from app.providers.destinations import ProviderTransport
from app.providers.error_logging import (
    classify_http_status, classify_stream_error_payload, compatible_provider,
    extract_error_fields, log_provider_failure,
)
from app.providers.base import BaseLLMProvider
from app.providers.catalog import model_supports_tool_calls
from app.providers.models import LLMMessage, LLMToolDeclaration, LLMChunk, LLMChunkType, Role
from app.presentation.compact import IMAGE_TOKENS

# Thinking tokens Nemotron may spend in balanced mode before it must answer.
NEMOTRON_BALANCED_BUDGET = 8192
STREAM_PROGRESS_TIMEOUT_SECONDS = 60.0


def _build_openai_messages(
    messages: List[LLMMessage],
    system_instruction: str,
) -> List[Dict[str, Any]]:
    """Convert internal LLMMessage objects to OpenAI chat completion message dicts."""
    openai_messages: List[Dict[str, Any]] = []
    if system_instruction:
        openai_messages.append({"role": "system", "content": system_instruction})

    for msg in messages:
        if msg.role == Role.USER:
            att_list = list(msg.attachments or [])
            if not att_list and msg.image_bytes and msg.image_mime:
                att_list = [{"bytes": msg.image_bytes, "mime_type": msg.image_mime}]
            if att_list:
                content_parts: List[Dict[str, Any]] = [{"type": "text", "text": msg.content}]
                for att in att_list:
                    if att.get("bytes") and att.get("mime_type"):
                        b64_data = base64.b64encode(att["bytes"]).decode("utf-8")
                        content_parts.append({
                            "type": "image_url",
                            "image_url": {"url": f"data:{att['mime_type']};base64,{b64_data}"},
                        })
                openai_messages.append({"role": "user", "content": content_parts})
            else:
                openai_messages.append({"role": "user", "content": msg.content})
        elif msg.role == Role.ASSISTANT:
            assistant: Dict[str, Any] = {"role": "assistant", "content": msg.content}
            if msg.tool_calls:
                assistant["tool_calls"] = [
                    {
                        "id": call["id"],
                        "type": "function",
                        "function": {
                            "name": call["name"],
                            "arguments": json.dumps(call["args"]),
                        },
                    }
                    for call in msg.tool_calls
                ]
            openai_messages.append(assistant)
        elif msg.role == Role.TOOL:
            openai_messages.append({
                "role": "tool",
                "tool_call_id": msg.tool_call_id or "call_0",
                "name": msg.name or "tool",
                "content": msg.content,
            })
    return openai_messages


def _estimate_input_tokens(
    system_instruction: str,
    openai_messages: List[Dict[str, Any]],
) -> int:
    """Approximate input token count for fallback usage reporting."""
    approx_tokens = len(system_instruction or "") // 4
    for message in openai_messages:
        content = message.get("content") or ""
        if isinstance(content, str):
            approx_tokens += len(content) // 4
        else:
            approx_tokens += sum(
                IMAGE_TOKENS if part["type"] == "image_url" else len(part.get("text") or "") // 4
                for part in content
            )
    return approx_tokens


def _strip_rejected_option(payload: Dict[str, Any], err_text: str) -> bool:
    """Strip an optional parameter rejected with HTTP 400 and report whether payload changed."""
    if "stream_options" in err_text and "stream_options" in payload:
        payload.pop("stream_options")
        return True
    if "chat_template_kwargs" in payload and any(
        word in err_text
        for word in ("chat_template", "enable_thinking", "reasoning_budget")
    ):
        payload.pop("chat_template_kwargs")
        return True
    if "tools" in payload and re.search(r"tool|function", err_text, re.IGNORECASE):
        payload.pop("tools", None)
        payload.pop("tool_choice", None)
        return True
    return False


def _parse_usage_chunk(chunk: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    """Extract normalized usage metadata from a streaming chunk when present."""
    usage_obj = chunk.get("usage")
    if not isinstance(usage_obj, dict) or (
        usage_obj.get("prompt_tokens") is None and usage_obj.get("total_tokens") is None
    ):
        return None
    p_tok = int(usage_obj.get("prompt_tokens") or 0)
    c_tok = int(usage_obj.get("completion_tokens") or 0)
    details = usage_obj.get("prompt_tokens_details") or {}
    cached_tok = int(details.get("cached_tokens") or 0) if isinstance(details, dict) else 0
    t_tok = int(usage_obj.get("total_tokens") or (p_tok + c_tok))
    return {
        "input_tokens": p_tok,
        "output_tokens": c_tok,
        "cached_tokens": cached_tok,
        "total_tokens": t_tok,
        "estimated": False,
    }


class _ToolCallAccumulator:
    """Accumulates streamed OpenAI tool_call deltas into start/delta/final LLMChunks."""

    def __init__(self, declared_names: set[str]):
        self._declared_names = declared_names
        self._accumulated: Dict[int, Dict[str, Any]] = {}
        self._announced: set[int] = set()
        self._last_delta_len: Dict[int, int] = {}

    def feed(self, tool_calls_delta: Any) -> tuple[List[LLMChunk], int, bool]:
        if not isinstance(tool_calls_delta, list):
            return [], 0, False
        emitted: List[LLMChunk] = []
        added_chars = 0
        had_progress = False
        for tc in tool_calls_delta:
            if not isinstance(tc, dict):
                continue
            raw_idx = tc.get("index")
            idx = 0 if raw_idx is None else raw_idx
            if idx not in self._accumulated:
                self._accumulated[idx] = {
                    "id": tc.get("id") or f"call_{idx}",
                    "name": "",
                    "arguments": "",
                }
            if tc.get("id"):
                self._accumulated[idx]["id"] = tc["id"]
            func = tc.get("function") or {}
            if not isinstance(func, dict):
                continue
            name_part = func.get("name")
            if isinstance(name_part, str) and name_part:
                current_name = self._accumulated[idx]["name"]
                # Some gateways repeat the full name with every arguments delta.
                if name_part in self._declared_names and name_part.startswith(current_name):
                    self._accumulated[idx]["name"] = name_part
                elif name_part != current_name:
                    self._accumulated[idx]["name"] += name_part
                if idx not in self._announced and self._accumulated[idx]["name"] in self._declared_names:
                    self._announced.add(idx)
                    emitted.append(
                        LLMChunk(
                            type=LLMChunkType.TOOL_START,
                            tool_call={
                                "id": self._accumulated[idx]["id"],
                                "name": self._accumulated[idx]["name"],
                            },
                        )
                    )
            if func.get("arguments"):
                added_chars += len(func["arguments"])
                self._accumulated[idx]["arguments"] += func["arguments"]
                if (
                    self._accumulated[idx]["name"] == "render_inline_ui"
                    and len(self._accumulated[idx]["arguments"]) - self._last_delta_len.get(idx, 0) >= 180
                ):
                    self._last_delta_len[idx] = len(self._accumulated[idx]["arguments"])
                    emitted.append(
                        LLMChunk(
                            type=LLMChunkType.TOOL_DELTA,
                            tool_call={
                                "id": self._accumulated[idx]["id"],
                                "name": "render_inline_ui",
                                "partial_args": self._accumulated[idx]["arguments"],
                            },
                        )
                    )
            if func.get("name") or func.get("arguments"):
                had_progress = True
        return emitted, added_chars, had_progress

    def finalize(self) -> List[LLMChunk]:
        chunks: List[LLMChunk] = []
        for _, call_data in sorted(self._accumulated.items()):
            args_str = call_data["arguments"]
            try:
                args = json.loads(args_str) if args_str else {}
            except Exception:
                args = {"raw_arguments": args_str}
            chunks.append(
                LLMChunk(
                    type=LLMChunkType.TOOL_CALL,
                    tool_call={
                        "id": call_data["id"],
                        "name": call_data["name"],
                        "args": args,
                    },
                )
            )
        return chunks


class OpenAICompatibleProvider(BaseLLMProvider):
    """
    Universal provider adapter for OpenAI-compatible chat completion APIs,
    including NVIDIA NIM, Groq, Together, vLLM, and OpenAI.
    """
    def __init__(
        self,
        model_id: str,
        model_name: str,
        api_key: Optional[str] = None,
        base_url: Optional[str] = None,
        *,
        custom_endpoint: bool = False,
    ):
        super().__init__(
            model_id=model_id,
            model_name=model_name,
            api_key=api_key or "not-needed",
            base_url=(base_url or "https://api.openai.com/v1").rstrip("/")
        )
        self.custom_endpoint = custom_endpoint

    def _build_payload(
        self,
        openai_messages: List[Dict[str, Any]],
        tools: Optional[List[LLMToolDeclaration]],
        temperature: float,
    ) -> Dict[str, Any]:
        payload: Dict[str, Any] = {
            "model": self.model_name,
            "messages": openai_messages,
            "stream": True,
            "stream_options": {"include_usage": True},
            "temperature": temperature,
            # No max_tokens: each provider applies its model's own output limit.
        }
        is_nim_nemotron = (
            "nvidia" in (self.base_url or "").lower()
            or "nemotron" in (self.model_name or "").lower()
        )
        if self.supports_thinking and is_nim_nemotron:
            # Nemotron on NVIDIA NIM. Balanced caps the thinking so a big request still
            # gets an answer instead of thinking for minutes; deep leaves it uncapped.
            if self.thinking == "fast":
                payload["chat_template_kwargs"] = {"enable_thinking": False}
            elif self.thinking == "balanced":
                payload["chat_template_kwargs"] = {"reasoning_budget": NEMOTRON_BALANCED_BUDGET}
        if tools and model_supports_tool_calls(self.model_name):
            payload["tools"] = [t.to_openai_schema() for t in tools]
            payload["tool_choice"] = "auto"
        return payload

    async def stream_chat(
        self,
        messages: List[LLMMessage],
        system_instruction: str,
        tools: Optional[List[LLMToolDeclaration]] = None,
        temperature: float = 0.2
    ) -> AsyncGenerator[LLMChunk, None]:
        url = f"{self.base_url}/chat/completions"
        provider = "custom" if self.custom_endpoint else compatible_provider(self.base_url)
        diagnostic = {"model": self.model_name, "secret": self.api_key}
        headers = {
            "Authorization": f"Bearer {self.api_key}",
            "Content-Type": "application/json",
            "Accept": "text/event-stream"
        }

        openai_messages = _build_openai_messages(messages, system_instruction)
        payload = self._build_payload(openai_messages, tools, temperature)
        approx_input_tokens = _estimate_input_tokens(system_instruction, openai_messages)
        output_chars = 0
        last_usage: Optional[Dict[str, Any]] = None
        tool_accumulator = _ToolCallAccumulator({tool.name for tool in (tools or [])})
        finish_reason: Optional[str] = None
        saw_terminal = False

        try:
            timeout = httpx.Timeout(STREAM_PROGRESS_TIMEOUT_SECONDS, connect=15.0)
            clock = asyncio.get_running_loop()
            client_kwargs: Dict[str, Any] = (
                {"transport": ProviderTransport(), "trust_env": False, "follow_redirects": False}
                if self.custom_endpoint
                else {}
            )
            async with httpx.AsyncClient(timeout=timeout, **client_kwargs) as client:
                # Retry without an option the provider rejects (stream_options, or the
                # thinking settings on a model that doesn't take them).
                for attempt in range(4):
                    async with client.stream("POST", url, headers=headers, json=payload) as response:
                        if response.status_code != 200:
                            err_text = (await response.aread()).decode("utf-8", errors="replace")[:16384]
                            if attempt < 3 and response.status_code == 400 and _strip_rejected_option(payload, err_text):
                                continue
                            code, detail = extract_error_fields(err_text)
                            reason, retryable, user_msg = classify_http_status(response.status_code, code)
                            log_provider_failure(
                                provider, "chat", status=response.status_code, reason=reason,
                                detail=detail, **diagnostic,
                            )
                            yield LLMChunk(
                                type=LLMChunkType.ERROR,
                                error=user_msg,
                                error_code=reason,
                                retryable=retryable,
                            )
                            return

                        # Keepalive lines can prevent a socket timeout without advancing the reply.
                        lines = response.aiter_lines()
                        deadline = clock.time() + STREAM_PROGRESS_TIMEOUT_SECONDS
                        while True:
                            async with asyncio.timeout_at(deadline):
                                line = await anext(lines, None)
                            if line is None:
                                break
                            line = line.strip()
                            if not line or not line.startswith("data:"):
                                continue

                            raw_json = line[len("data:"):].strip()
                            if raw_json == "[DONE]":
                                saw_terminal = True
                                break
                            try:
                                chunk = json.loads(raw_json)
                            except Exception:
                                continue
                            if not isinstance(chunk, dict):
                                continue

                            if chunk.get("error"):
                                err = classify_stream_error_payload(
                                    chunk["error"], provider=provider, operation="chat", **diagnostic,
                                )
                                log_provider_failure(
                                    provider, "chat", reason=err.reason, status=err.http_status,
                                    detail=err.upstream_detail, **diagnostic,
                                )
                                yield LLMChunk(
                                    type=LLMChunkType.ERROR,
                                    error=err.user_message,
                                    error_code=err.reason,
                                    retryable=err.retryable,
                                )
                                return

                            parsed_usage = _parse_usage_chunk(chunk)
                            if parsed_usage is not None:
                                last_usage = parsed_usage
                                deadline = clock.time() + STREAM_PROGRESS_TIMEOUT_SECONDS

                            choices = chunk.get("choices") or []
                            if not isinstance(choices, list) or not choices or not isinstance(choices[0], dict):
                                continue

                            reason = choices[0].get("finish_reason")
                            if isinstance(reason, str) and reason:
                                saw_terminal = True
                                if reason == "content_filter":
                                    log_provider_failure(
                                        provider, "chat", reason="content_filtered",
                                        detail="finish_reason=content_filter", **diagnostic,
                                    )
                                    yield LLMChunk(
                                        type=LLMChunkType.ERROR,
                                        error="The model could not finish the response due to safety or content filters.",
                                        error_code="content_filtered",
                                        retryable=False,
                                    )
                                    return
                                if reason == "length":
                                    finish_reason = "length"
                                deadline = clock.time() + STREAM_PROGRESS_TIMEOUT_SECONDS

                            delta = choices[0].get("delta") or {}
                            if not isinstance(delta, dict):
                                continue

                            reasoning_token = delta.get("reasoning_content") or delta.get("reasoning")
                            if isinstance(reasoning_token, str) and reasoning_token:
                                output_chars += len(reasoning_token)
                                yield LLMChunk(type=LLMChunkType.REASONING, text=reasoning_token)
                                deadline = clock.time() + STREAM_PROGRESS_TIMEOUT_SECONDS

                            text_token = delta.get("content")
                            if text_token:
                                output_chars += len(text_token)
                                yield LLMChunk(type=LLMChunkType.TOKEN, text=text_token)
                                deadline = clock.time() + STREAM_PROGRESS_TIMEOUT_SECONDS

                            emitted_tc, added_chars, had_tc_progress = tool_accumulator.feed(delta.get("tool_calls"))
                            output_chars += added_chars
                            for tc_chunk in emitted_tc:
                                yield tc_chunk
                            if had_tc_progress:
                                deadline = clock.time() + STREAM_PROGRESS_TIMEOUT_SECONDS
                        break

            if not saw_terminal:
                log_provider_failure(provider, "chat", reason="incomplete_stream", **diagnostic)
                yield LLMChunk(
                    type=LLMChunkType.ERROR,
                    error="The provider closed the response before finishing. Try again.",
                    error_code="incomplete_stream",
                    retryable=True,
                )
                return

            for tc_chunk in tool_accumulator.finalize():
                yield tc_chunk

            if last_usage is None:
                est_in = approx_input_tokens
                est_out = max(1, output_chars // 4) if output_chars else 0
                last_usage = {
                    "input_tokens": est_in,
                    "output_tokens": est_out,
                    "cached_tokens": 0,
                    "total_tokens": est_in + est_out,
                    "estimated": True,
                }
            yield LLMChunk(type=LLMChunkType.USAGE, usage=last_usage)
            yield LLMChunk(type=LLMChunkType.DONE, finish_reason=finish_reason)

        except (TimeoutError, httpx.TimeoutException) as error:
            log_provider_failure(provider, "chat", reason="timeout", error=error, **diagnostic)
            yield LLMChunk(
                type=LLMChunkType.ERROR,
                error="The model request timed out.",
                error_code="timeout",
                retryable=True,
            )
        except Exception as error:
            log_provider_failure(provider, "chat", reason="network_error", error=error, **diagnostic)
            yield LLMChunk(
                type=LLMChunkType.ERROR,
                error="Could not complete the provider response.",
                error_code="network_error",
                retryable=True,
            )
