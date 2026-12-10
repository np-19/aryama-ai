"""Log provider diagnostics without recording upstream bodies or exception text."""
import logging
import re
from urllib.parse import urlsplit

logger = logging.getLogger("app.providers")

_PROVIDER_HOSTS = {
    "api.aicredits.in": "aicredits",
    "api.openai.com": "openai",
    "api.groq.com": "groq",
    "integrate.api.nvidia.com": "nvidia",
}

_STATUS_REASONS = {
    400: ("invalid_request", "The provider rejected the request."),
    401: ("authentication_failed", "The provider rejected the API key."),
    402: ("billing_required", "The provider requires credits or billing setup."),
    403: ("access_denied", "The provider denied access to this model or request."),
    404: ("not_found", "The provider could not find the model or endpoint."),
    429: ("rate_limited", "The provider rate limit was reached. Try again shortly."),
    529: ("overloaded", "The provider is overloaded. Try again shortly."),
}

_ERROR_REASONS = {
    "authentication_error": "authentication_failed",
    "invalid_api_key": "authentication_failed",
    "insufficient_quota": "quota_exceeded",
    "permission_error": "access_denied",
    "model_not_found": "not_found",
    "rate_limit_error": "rate_limited",
    "rate_limit_exceeded": "rate_limited",
    "overloaded_error": "overloaded",
    "invalid_request_error": "invalid_request",
    "server_error": "upstream_failure",
    "api_error": "upstream_failure",
}


def compatible_provider(base_url: str) -> str:
    return _PROVIDER_HOSTS.get(urlsplit(base_url).hostname, "openai-compatible")


def stream_error_reason(payload) -> str:
    if isinstance(payload, dict):
        for field in ("code", "type"):
            value = payload.get(field)
            if isinstance(value, str) and value in _ERROR_REASONS:
                return _ERROR_REASONS[value]
    return "stream_error"


def provider_http_message(status: int) -> str:
    _, message = _STATUS_REASONS.get(
        status, ("http_error", "The model provider could not complete the request."),
    )
    return f"{message} (HTTP {status})"


def log_provider_failure(
    provider: str, operation: str, *, model: str | None = None,
    status: int | None = None, reason: str | None = None,
    error: Exception | None = None, secret: str | None = None,
) -> None:
    if reason is None:
        reason = _STATUS_REASONS.get(status, ("http_error", ""))[0]
        if reason == "http_error" and status is not None and status >= 500:
            reason = "upstream_failure"
    if secret and model:
        model = model.replace(secret, "[redacted]")
    model = re.sub(r"[^\w./:@\[\]-]", "?", model or "")[:120]
    fields = [f"provider={provider}", f"operation={operation}", f"reason={reason}"]
    if model:
        fields.append(f"model={model}")
    if status is not None:
        fields.append(f"http_status={status}")
    if error is not None:
        fields.append(f"exception={type(error).__name__}")
    logger.error("Provider failure | %s", " ".join(fields))
