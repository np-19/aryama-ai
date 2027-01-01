import asyncio
import json
from contextlib import aclosing
from typing import AsyncGenerator, List, Optional
from google import genai
from google.genai import types

from app.core.config import settings
from app.core.retry import is_transient_gemini_error, retry_delay
from app.providers.error_logging import (
    classify_http_status, format_error, log_provider_failure, provider_http_message,
)
from app.providers.base import BaseLLMProvider
from app.providers.models import LLMMessage, LLMToolDeclaration, LLMChunk, LLMChunkType, Role

def build_gemini_contents(messages: List[LLMMessage]) -> List[types.Content]:
    """Converts normalized LLMMessage items into Gemini Content turns ending with a non-empty user turn."""
    contents: List[types.Content] = []
    gemini_call_ids = {}
    for msg in messages:
        if msg.role == Role.USER:
            parts: List[types.Part] = []
            if msg.attachments:
                for att in msg.attachments:
                    if att.get("bytes") and att.get("mime_type"):
                        parts.append(types.Part.from_bytes(data=att["bytes"], mime_type=att["mime_type"]))
            elif msg.image_bytes and msg.image_mime:
                parts.append(types.Part.from_bytes(data=msg.image_bytes, mime_type=msg.image_mime))
            if msg.content and msg.content.strip():
                parts.append(types.Part.from_text(text=msg.content))
            if not parts:
                # Gemini strips empty text parts; keep a non-empty fallback so the request never ends on a model turn.
                parts.append(types.Part.from_text(text="Continue."))
            contents.append(types.Content(role="user", parts=parts))
        elif msg.role == Role.ASSISTANT:
            model_parts: List[types.Part] = []
            if msg.content:
                model_parts.append(types.Part.from_text(text=msg.content))
            for call in (msg.tool_calls or []):
                part = types.Part.from_function_call(
                    name=call.get("name") or "tool",
                    args=call.get("args") if isinstance(call.get("args"), dict) else {},
                )
                part.thought_signature = call.get("gemini_thought_signature")
                if provider_id := call.get("gemini_call_id"):
                    part.function_call.id = provider_id
                    gemini_call_ids[call["id"]] = provider_id
                model_parts.append(part)
            if not model_parts:
                model_parts.append(types.Part.from_text(text=""))
            contents.append(types.Content(role="model", parts=model_parts))
        elif msg.role == Role.TOOL:
            try:
                res_obj = json.loads(msg.content)
            except Exception:
                res_obj = {"result": msg.content}
            part = types.Part.from_function_response(name=msg.name or "tool", response={"result": res_obj})
            if msg.tool_call_id in gemini_call_ids:
                part.function_response.id = gemini_call_ids[msg.tool_call_id]
            if contents and contents[-1].parts and contents[-1].parts[-1].function_response:
                contents[-1].parts.append(part)
            else:
                contents.append(types.Content(role="user", parts=[part]))

    if not contents or contents[-1].role != "user":
        contents.append(types.Content(role="user", parts=[types.Part.from_text(text="Continue.")]))
    return contents


# Levels to try, in order (models reject the ones they don't support). Balanced sends
# no level: the model's own default. Lite models think least at MINIMAL; others start at LOW.
GEMINI_THINKING_LEVELS = {"fast": ["MINIMAL", "LOW"], "deep": ["HIGH"]}


class GeminiProvider(BaseLLMProvider):
    def _create_client(self):
        return genai.Client(
            api_key=self.api_key or settings.GEMINI_API_KEY,
            http_options={"api_version": "v1beta"},
        )

    async def stream_chat(
        self,
        messages: List[LLMMessage],
        system_instruction: str,
        tools: Optional[List[LLMToolDeclaration]] = None,
        temperature: float = 0.2
    ) -> AsyncGenerator[LLMChunk, None]:
        with self._create_client() as client:
            async with client.aio as async_client:
                async with aclosing(self._stream_chat(async_client, messages, system_instruction, tools, temperature)) as chunks:
                    async for chunk in chunks:
                        yield chunk

    async def _stream_chat(self, client, messages, system_instruction, tools, temperature):
        contents = build_gemini_contents(messages)

        gemini_tools = None
        if tools:
            declarations = [t.to_gemini_schema() for t in tools]
            gemini_tools = [types.Tool(function_declarations=declarations)]

        def build_config(thinking_config):
            return types.GenerateContentConfig(
                system_instruction=system_instruction,
                tools=gemini_tools,
                temperature=temperature,
                thinking_config=thinking_config,
            )

        # Thinking settings to try in order: the chosen levels, then without a level,
        # then without thinking settings at all.
        thinking_attempts: List[Optional[types.ThinkingConfig]] = [None]
        if self.supports_thinking:
            thinking_attempts = [
                types.ThinkingConfig(include_thoughts=True, thinking_level=level)
                for level in GEMINI_THINKING_LEVELS.get(self.thinking, [])
            ] + [types.ThinkingConfig(include_thoughts=True), None]

        async def open_stream():
            # The API reports a rejected setting on the first read, so read one chunk
            # before settling on a config.
            for index, thinking_config in enumerate(thinking_attempts):
                config = build_config(thinking_config)
                for attempt in range(3):
                    stream = None
                    try:
                        try:
                            stream = await client.models.generate_content_stream(
                                model=self.model_name, contents=contents, config=config,
                            )
                            first = await anext(stream)
                        except StopAsyncIteration:
                            return
                        except Exception as ex:
                            if is_transient_gemini_error(ex) and attempt < 2:
                                if stream is not None:
                                    await stream.aclose()
                                    stream = None
                                await asyncio.sleep(retry_delay(attempt, 0.5, 5.0))
                                continue
                            if index + 1 < len(thinking_attempts) and "thinking" in str(ex).lower():
                                break
                            raise
                        yield first
                        async for chunk in stream:
                            yield chunk
                        return
                    finally:
                        if stream is not None:
                            await stream.aclose()

        try:
            last_usage = None
            finish_reason = None
            async with aclosing(open_stream()) as stream:
                async for chunk in stream:
                    usage_meta = getattr(chunk, "usage_metadata", None)
                    if usage_meta:
                        prompt_tokens = int(getattr(usage_meta, "prompt_token_count", 0) or 0)
                        candidates_tokens = int(getattr(usage_meta, "candidates_token_count", 0) or 0)
                        thoughts_tokens = int(getattr(usage_meta, "thoughts_token_count", 0) or 0)
                        cached_tokens = int(getattr(usage_meta, "cached_content_token_count", 0) or 0)
                        output_tokens = candidates_tokens + thoughts_tokens
                        total_tokens = int(getattr(usage_meta, "total_token_count", 0) or (prompt_tokens + output_tokens))
                        last_usage = {
                            "input_tokens": prompt_tokens,
                            "output_tokens": output_tokens,
                            "cached_tokens": cached_tokens,
                            "total_tokens": total_tokens,
                            "estimated": False,
                        }
                    if chunk.candidates and "MAX_TOKENS" in str(getattr(chunk.candidates[0], "finish_reason", "") or ""):
                        finish_reason = "length"
                    if not chunk.candidates or not chunk.candidates[0].content:
                        continue
                    for part in chunk.candidates[0].content.parts or []:
                        if part.text and part.thought:
                            yield LLMChunk(type=LLMChunkType.REASONING, text=part.text)
                        elif part.text:
                            yield LLMChunk(type=LLMChunkType.TOKEN, text=part.text)
                        if part.function_call:
                            yield LLMChunk(
                                type=LLMChunkType.TOOL_CALL,
                                tool_call={
                                    "name": part.function_call.name,
                                    "args": dict(part.function_call.args) if part.function_call.args else {},
                                    "gemini_thought_signature": part.thought_signature,
                                    "gemini_call_id": part.function_call.id,
                                }
                            )
            if last_usage:
                yield LLMChunk(type=LLMChunkType.USAGE, usage=last_usage)
            yield LLMChunk(type=LLMChunkType.DONE, finish_reason=finish_reason)
        except Exception as error:
            status = getattr(error, "code", None)
            status = status if type(status) is int and 400 <= status <= 599 else None
            reason, retryable, user_msg = (
                classify_http_status(status) if status else ("upstream_failure", True, "Could not complete the Gemini response.")
            )
            log_provider_failure(
                "gemini", "chat", model=self.model_name, secret=self.api_key, status=status,
                reason=reason, error=error, detail=format_error(error, self.api_key),
            )
            yield LLMChunk(type=LLMChunkType.ERROR, error=user_msg, error_code=reason, retryable=retryable)
