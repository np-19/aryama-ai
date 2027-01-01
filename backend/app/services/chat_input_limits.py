"""Limits for the HTTP request, stored attachments, and model-facing chat input."""

from fastapi import HTTPException
from starlette.responses import JSONResponse

from app.presentation.compact import IMAGE_TOKENS

MAX_CHAT_IMAGE_BYTES = 20 * 1024 * 1024
MAX_CHAT_FILE_BYTES = 50 * 1024 * 1024
MAX_CHAT_ATTACHMENT_BYTES = 64 * 1024 * 1024
MAX_CHAT_BODY_BYTES = MAX_CHAT_ATTACHMENT_BYTES + 2 * 1024 * 1024
MAX_CHAT_ATTACHMENTS = 10
MAX_CHAT_PROMPT_CHARS = 32_000
MAX_ATTACHMENT_CONTEXT_CHARS = 48_000
MAX_ATTACHMENT_PREVIEW_CHARS = 12_000

ATTACHMENT_LIMIT_DETAIL = "Chat attachments are limited to 64 MiB total per message."


class ChatBodyLimitMiddleware:
    """Count bytes upstream of multipart parsing, even for streamed requests."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http" or scope["method"] != "POST" or scope["path"] != "/api/chat/stream":
            await self.app(scope, receive, send)
            return

        detail = "The chat request exceeds the 66 MiB upload limit."
        length = dict(scope["headers"]).get(b"content-length", b"")
        if length.isdigit() and int(length) > MAX_CHAT_BODY_BYTES:
            await JSONResponse({"detail": detail}, status_code=413)(scope, receive, send)
            return

        received = 0

        async def read_limited():
            nonlocal received
            message = await receive()
            if message["type"] == "http.request":
                received += len(message.get("body", b""))
                if received > MAX_CHAT_BODY_BYTES:
                    raise HTTPException(413, detail)
            return message

        await self.app(scope, read_limited, send)


def chat_input_tokens(text: str, image_count: int = 0) -> int:
    # Conservative cross-provider estimate. Keep extra room for tools and replies.
    return (len(text.encode("utf-8")) + 2) // 3 + image_count * IMAGE_TOKENS


def validate_chat_input(prompt: str, image_count: int, model_spec) -> None:
    context_window = model_spec.context_window if model_spec else 131072
    if chat_input_tokens(prompt, image_count) > context_window * 0.6:
        raise HTTPException(413, "The prompt and attachments are too large for this model. Shorten the prompt or attach fewer files.")


def prepend_attachment_context(blocks: list[str], prompt: str) -> str:
    if not blocks:
        return prompt
    context = "\n\n".join(blocks)
    if len(context) > MAX_ATTACHMENT_CONTEXT_CHARS:
        notice = "\n[Attachment previews truncated. The original files remain available.]"
        context = context[:MAX_ATTACHMENT_CONTEXT_CHARS - len(notice)] + notice
    return f"{context}\n\n{prompt}"
