"""Log provider diagnostics without recording upstream secrets."""
import json
import logging
import re
from typing import Any, Optional, Tuple
from urllib.parse import urlsplit

logger = logging.getLogger("app.providers")

_PROVIDER_HOSTS = {
    "api.openai.com": "openai",
    "api.groq.com": "groq",
    "integrate.api.nvidia.com": "nvidia",
}

_TOKEN_PATTERNS = (
    (re.compile(r"Bearer\s+[A-Za-z0-9._~+/=-]{8,}", re.IGNORECASE), "Bearer [redacted]"),
    (re.compile(r"AIza[A-Za-z0-9_-]{20,}"), "[redacted-key]"),
    (re.compile(r"sk-(?:ant-|proj-)?[A-Za-z0-9_-]{16,}"), "[redacted-key]"),
    (re.compile(r"gsk_[A-Za-z0-9_-]{16,}"), "[redacted-key]"),
    (re.compile(r"nvapi-[A-Za-z0-9_-]{16,}"), "[redacted-key]"),
)

_REASON_META = {
    "invalid_request": (False, "The model provider rejected the request."),
    "authentication_failed": (False, "The model provider rejected the API key. Check your provider credentials."),
    "billing_required": (False, "The model provider requires credits or billing setup."),
    "access_denied": (False, "The model provider denied access to this model or request."),
    "not_found": (False, "The selected model or endpoint was not found by the provider."),
    "rate_limited": (True, "The model provider rate limit or quota was reached. Try again shortly."),
    "quota_exceeded": (True, "The model provider rate limit or quota was reached. Try again shortly."),
    "overloaded": (True, "The model provider is temporarily overloaded. Try again shortly."),
    "upstream_failure": (True, "The model provider encountered a server error. Try again shortly."),
    "timeout": (True, "The model request timed out."),
    "content_filtered": (False, "The model could not finish the response due to safety or content filters."),
    "stream_error": (True, "The model provider interrupted the response."),
    "network_error": (True, "Could not reach the model provider. Try again shortly."),
    "invalid_response": (False, "LLM Generation Error: The model response could not be completed."),
    "incomplete_stream": (True, "The model provider closed the connection before completing the response."),
}

_STATUS_REASONS = {
    400: ("invalid_request", _REASON_META["invalid_request"][1]),
    401: ("authentication_failed", _REASON_META["authentication_failed"][1]),
    402: ("billing_required", _REASON_META["billing_required"][1]),
    403: ("access_denied", _REASON_META["access_denied"][1]),
    404: ("not_found", _REASON_META["not_found"][1]),
    429: ("rate_limited", _REASON_META["rate_limited"][1]),
    503: ("overloaded", _REASON_META["overloaded"][1]),
    529: ("overloaded", _REASON_META["overloaded"][1]),
}

_ERROR_REASONS = {
    "authentication_error": "authentication_failed",
    "invalid_api_key": "authentication_failed",
    "unauthenticated": "authentication_failed",
    "insufficient_quota": "quota_exceeded",
    "resource_exhausted": "quota_exceeded",
    "permission_error": "access_denied",
    "permission_denied": "access_denied",
    "model_not_found": "not_found",
    "not_found": "not_found",
    "rate_limit_error": "rate_limited",
    "rate_limit_exceeded": "rate_limited",
    "overloaded_error": "overloaded",
    "unavailable": "overloaded",
    "invalid_request_error": "invalid_request",
    "invalid_argument": "invalid_request",
    "server_error": "upstream_failure",
    "api_error": "upstream_failure",
}


class ProviderError(Exception):
    def __init__(
        self,
        *,
        provider: str,
        operation: str,
        reason: str,
        retryable: bool,
        user_message: str,
        model: Optional[str] = None,
        http_status: Optional[int] = None,
        upstream_detail: Optional[str] = None,
        message: Optional[str] = None,
    ):
        super().__init__(message or user_message)
        self.provider = provider
        self.operation = operation
        self.model = model
        self.http_status = http_status
        self.reason = reason
        self.retryable = retryable
        self.user_message = user_message
        self.upstream_detail = upstream_detail


def redact_text(text: str, max_len: int = 300, secret: Optional[str] = None) -> str:
    out = text
    if secret and len(secret) >= 4:
        out = out.replace(secret, "[redacted]")
    for pattern, replacement in _TOKEN_PATTERNS:
        out = pattern.sub(replacement, out)
    out = re.sub(r"[\r\n\t\x00-\x1f\x7f]+", " ", out)
    out = re.sub(r"\s{2,}", " ", out).strip()
    if len(out) <= max_len:
        return out
    return out[: max(0, max_len - 1)] + "…"


def format_error(err: Any, secret: Optional[str] = None) -> str:
    if isinstance(err, Exception):
        name = type(err).__name__ or "Error"
        msg = str(err) or "Unknown error"
        return redact_text(f"{name}: {msg}", 300, secret)
    return redact_text(str(err), 300, secret)


def compatible_provider(base_url: str) -> str:
    return _PROVIDER_HOSTS.get(urlsplit(base_url).hostname or "", "openai-compatible")


def stream_error_reason(payload: Any) -> str:
    if isinstance(payload, dict):
        for field in ("code", "type", "status"):
            value = payload.get(field)
            if isinstance(value, str) and value.strip().lower() in _ERROR_REASONS:
                return _ERROR_REASONS[value.strip().lower()]
    return "stream_error"


def classify_http_status(status: int, error_code_or_type: Optional[str] = None) -> Tuple[str, bool, str]:
    code_reason = (
        _ERROR_REASONS.get(error_code_or_type.strip().lower())
        if isinstance(error_code_or_type, str) and error_code_or_type.strip()
        else None
    )
    if code_reason:
        reason = code_reason
    elif status in _STATUS_REASONS:
        reason = _STATUS_REASONS[status][0]
    elif status >= 500:
        reason = "upstream_failure"
    else:
        reason = "invalid_request"
    retryable, user_message = _REASON_META[reason]
    if reason == "upstream_failure" and status >= 500:
        user_message = f"The model provider encountered a server error (HTTP {status}). Try again shortly."
    return reason, retryable, user_message


def extract_error_fields(raw_body: str) -> Tuple[Optional[str], Optional[str]]:
    trimmed = (raw_body or "").strip()
    if not trimmed:
        return None, None
    try:
        parsed = json.loads(trimmed)
        if isinstance(parsed, list) and parsed and isinstance(parsed[0], dict):
            parsed = parsed[0]
        if not isinstance(parsed, dict):
            return None, trimmed
        err = parsed.get("error") if isinstance(parsed.get("error"), dict) else parsed
        code = next(
            (err.get(k) for k in ("type", "code", "status") if isinstance(err.get(k), str) and err.get(k)),
            None,
        )
        detail = next(
            (v for v in (err.get("message"), err.get("detail"), parsed.get("error") if isinstance(parsed.get("error"), str) else None) if isinstance(v, str) and v),
            trimmed,
        )
        return code, detail
    except Exception:
        return None, trimmed


def classify_stream_error_payload(
    payload: Any,
    *,
    provider: str,
    operation: str,
    model: Optional[str] = None,
    secret: Optional[str] = None,
) -> ProviderError:
    obj = payload if isinstance(payload, dict) else {}
    nested = obj.get("error") if isinstance(obj.get("error"), dict) else obj
    code = next(
        (nested.get(k) for k in ("type", "code", "status") if isinstance(nested.get(k), str) and nested.get(k)),
        None,
    )
    raw_msg = next(
        (v for v in (nested.get("message"), nested.get("detail"), payload if isinstance(payload, str) else None) if isinstance(v, str) and v),
        None,
    )
    status = nested.get("code") if isinstance(nested.get("code"), int) and not isinstance(nested.get("code"), bool) else 0
    if code or status:
        reason, retryable, user_message = classify_http_status(status, code)
    else:
        reason = "stream_error"
        retryable, user_message = _REASON_META[reason]
    return ProviderError(
        provider=provider,
        operation=operation,
        model=model,
        http_status=status if status > 0 else None,
        reason=reason,
        retryable=retryable,
        user_message=user_message,
        upstream_detail=redact_text(raw_msg, 300, secret) if raw_msg else None,
        message=f"{provider} stream error: {reason}",
    )


def provider_http_message(status: int) -> str:
    _, _, message = classify_http_status(status)
    return message


def log_provider_failure(
    provider: str, operation: str, *, model: str | None = None,
    status: int | None = None, reason: str | None = None,
    error: Exception | None = None, secret: str | None = None,
    detail: str | None = None,
) -> None:
    if reason is None:
        reason, _, _ = classify_http_status(status or 0) if status is not None else ("http_error", False, "")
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
    if detail:
        fields.append(f"detail={redact_text(detail, 240, secret)!r}")
    logger.error("Provider failure | %s", " ".join(fields))
