import asyncio
import json
from typing import AsyncGenerator, List, Optional
from google import genai
from google.genai import types

from app.core.config import settings
from app.providers.error_logging import log_provider_failure, provider_http_message
from app.providers.base import BaseLLMProvider
from app.providers.models import LLMMessage, LLMToolDeclaration, LLMChunk, LLMChunkType, Role

def build_gemini_contents(messages: List[LLMMessage]) -> List[types.Content]:
    """Converts normalized LLMMessage items into Gemini Content turns ending with a non-empty user turn."""
    contents: List[types.Content] = []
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
            contents.append(types.Content(role="model", parts=[types.Part.from_text(text=msg.content or "")]))
        elif msg.role == Role.TOOL:
            try:
                res_obj = json.loads(msg.content)
            except Exception:
                res_obj = {"result": msg.content}
            contents.append(types.Content(
                role="user",
                parts=[types.Part.from_function_response(name=msg.name or "tool", response={"result": res_obj})]
            ))

    if not contents or contents[-1].role != "user":
        contents.append(types.Content(role="user", parts=[types.Part.from_text(text="Continue.")]))
    return contents


# Levels to try, in order (models reject the ones they don't support). Balanced sends
# no level: the model's own default. Lite models think least at MINIMAL; others start at LOW.
GEMINI_THINKING_LEVELS = {"fast": ["MINIMAL", "LOW"], "deep": ["HIGH"]}


class GeminiProvider(BaseLLMProvider):
    def __init__(
        self,
        model_id: str,
        model_name: str,
        api_key: Optional[str] = None,
        base_url: Optional[str] = None
    ):
        super().__init__(model_id=model_id, model_name=model_name, api_key=api_key, base_url=base_url)
        resolved_key = self.api_key or settings.GEMINI_API_KEY
        self.client = genai.Client(api_key=resolved_key, http_options={"api_version": "v1beta"})

    async def stream_chat(
        self,
        messages: List[LLMMessage],
        system_instruction: str,
        tools: Optional[List[LLMToolDeclaration]] = None,
        temperature: float = 0.2
    ) -> AsyncGenerator[LLMChunk, None]:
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
                try:
                    stream = await self.client.aio.models.generate_content_stream(
                        model=self.model_name,
                        contents=contents,
                        config=build_config(thinking_config),
                    )
                    first = await stream.__anext__()
                except StopAsyncIteration:
                    return
                except Exception as ex:
                    if index + 1 < len(thinking_attempts) and "thinking" in str(ex).lower():
                        continue
                    raise
                yield first
                async for chunk in stream:
                    yield chunk
                return

        try:
            last_usage = None
            finish_reason = None
            async for chunk in open_stream():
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
                                "args": dict(part.function_call.args) if part.function_call.args else {}
                            }
                        )
            if last_usage:
                yield LLMChunk(type=LLMChunkType.USAGE, usage=last_usage)
            yield LLMChunk(type=LLMChunkType.DONE, finish_reason=finish_reason)
        except Exception as error:
            status = getattr(error, "code", None)
            status = status if type(status) is int and 400 <= status <= 599 else None
            log_provider_failure(
                "gemini", "chat", model=self.model_name, secret=self.api_key, status=status,
                reason=None if status else "request_failed", error=error,
            )
            message = provider_http_message(status) if status else "Could not complete the Gemini response."
            yield LLMChunk(type=LLMChunkType.ERROR, error=message)
