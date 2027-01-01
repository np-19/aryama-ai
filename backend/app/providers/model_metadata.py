"""Model metadata extraction and fallback registry for connected provider integrations.

Resolution waterfall (highest priority first):
1. Live metadata returned by the provider's `GET /models` endpoint (Gemini, OpenRouter,
   Together, Fireworks, Groq, vLLM, LiteLLM, Anthropic, Mistral, etc.).
2. Aryama's built-in `MODEL_CATALOG` exact/slug match.
3. Built-in family/model registry (`known_models.FAMILY_RULES`) + ID heuristics.
4. Provider-level safe defaults.
"""

from __future__ import annotations

import re
from typing import Any, Dict, Optional

from app.providers.catalog import MODEL_CATALOG, model_supports_tool_calls
from app.providers.known_models import FAMILY_RULES, humanize_model_name, normalize_slug

DEFAULT_CONTEXT_WINDOW = 32768
MIN_CONTEXT_WINDOW = 1024
MAX_CONTEXT_WINDOW = 10_000_000

_CTX_K_RE = re.compile(r"(?:^|[-_])(4|8|16|32|64|128|200|256|512)k(?:$|[-_])")
_CTX_M_RE = re.compile(r"(?:^|[-_])([12])m(?:$|[-_])")
_VISION_HINT_RE = re.compile(r"vision|(?:^|[-_])vl(?:$|[-_])|multimodal|omni")
_THINKING_HINT_RE = re.compile(r"thinking|reasoner|reasoning|(?:^|[-_])r1(?:$|[-_])")


def _coerce_context_window(value: Any) -> Optional[int]:
    if isinstance(value, bool) or value is None:
        return None
    try:
        num = int(value)
    except (TypeError, ValueError):
        return None
    if MIN_CONTEXT_WINDOW <= num <= MAX_CONTEXT_WINDOW:
        return num
    return None


def _coerce_capability_bool(value: Any) -> Optional[bool]:
    if isinstance(value, bool):
        return value
    if isinstance(value, dict):
        for key in ("supported", "enabled", "available"):
            nested = value.get(key)
            if isinstance(nested, bool):
                return nested
        types = value.get("types")
        if isinstance(types, dict) and types:
            statuses = [
                t.get("supported")
                for t in types.values()
                if isinstance(t, dict) and isinstance(t.get("supported"), bool)
            ]
            if any(statuses):
                return True
            if statuses and all(s is False for s in statuses):
                return False
    return None


def _clean_text(value: Any, max_len: int) -> Optional[str]:
    if not isinstance(value, str):
        return None
    cleaned = " ".join(value.split()).strip()
    if not cleaned:
        return None
    return cleaned[:max_len]


def _extract_context_window(raw_row: Dict[str, Any]) -> Optional[int]:
    top_provider = raw_row.get("top_provider") if isinstance(raw_row.get("top_provider"), dict) else {}
    model_info = raw_row.get("model_info") if isinstance(raw_row.get("model_info"), dict) else {}
    limits = raw_row.get("limits") if isinstance(raw_row.get("limits"), dict) else {}
    limit = raw_row.get("limit") if isinstance(raw_row.get("limit"), dict) else {}

    # Do not read top-level `max_tokens` (Anthropic uses it for max output tokens).
    for candidate in (
        raw_row.get("inputTokenLimit"),
        raw_row.get("max_input_tokens"),
        raw_row.get("context_window"),
        raw_row.get("context_length"),
        raw_row.get("max_context_length"),
        raw_row.get("max_model_len"),
        raw_row.get("max_context_tokens"),
        raw_row.get("max_sequence_length"),
        raw_row.get("max_position_embeddings"),
        raw_row.get("n_ctx"),
        top_provider.get("context_length"),
        model_info.get("max_input_tokens"),
        model_info.get("max_tokens"),
        limits.get("context"),
        limits.get("context_window"),
        limits.get("input_tokens"),
        limit.get("context"),
        limit.get("input"),
    ):
        coerced = _coerce_context_window(candidate)
        if coerced is not None:
            return coerced
    return None


def extract_discovered_metadata(provider: str, raw_row: Any) -> Optional[Dict[str, Any]]:
    """Extract normalized metadata directly from one provider `/models` entry."""
    if isinstance(raw_row, str):
        raw_row = {"id": raw_row}
    if not isinstance(raw_row, dict):
        return None

    raw_id = raw_row.get("id") or raw_row.get("name")
    if not isinstance(raw_id, str):
        return None
    raw_id = raw_id.strip()
    if not (0 < len(raw_id) <= 200):
        return None
    model_id = raw_id.removeprefix("models/") if provider == "gemini" else raw_id

    raw_name = (
        raw_row.get("displayName")
        or raw_row.get("display_name")
        or raw_row.get("title")
        or (raw_row.get("name") if raw_row.get("id") else None)
    )
    name = _clean_text(raw_name, 120)
    if name and (name == model_id or name.startswith("models/")):
        name = None

    description = _clean_text(raw_row.get("description"), 240)
    context_window = _extract_context_window(raw_row)

    caps = raw_row.get("capabilities") if isinstance(raw_row.get("capabilities"), dict) else {}
    arch = raw_row.get("architecture") if isinstance(raw_row.get("architecture"), dict) else {}
    model_info = raw_row.get("model_info") if isinstance(raw_row.get("model_info"), dict) else {}
    input_modalities = (
        arch.get("input_modalities")
        or raw_row.get("input_modalities")
        or raw_row.get("modalities")
    )
    supported_params = raw_row.get("supported_parameters")

    vision: Optional[bool] = None
    for candidate in (
        raw_row.get("vision"),
        raw_row.get("supports_vision"),
        raw_row.get("supports_image_input"),
        raw_row.get("image_input"),
        caps.get("vision"),
        caps.get("image_input"),
        caps.get("images"),
        caps.get("multimodal"),
        model_info.get("supports_vision"),
    ):
        vision = _coerce_capability_bool(candidate)
        if vision is not None:
            break
    if vision is None:
        max_images = raw_row.get("max_images")
        if isinstance(max_images, int) and not isinstance(max_images, bool):
            vision = max_images > 0
    if vision is None and isinstance(input_modalities, list):
        lowered = {str(m).lower() for m in input_modalities}
        if lowered:
            vision = "image" in lowered or "vision" in lowered or "video" in lowered
    if vision is None:
        modality_str = arch.get("modality") or raw_row.get("modality")
        if isinstance(modality_str, str) and modality_str.strip():
            input_side = modality_str.split("->", 1)[0].lower()
            vision = "image" in input_side or "vision" in input_side

    tools: Optional[bool] = None
    for candidate in (
        raw_row.get("tools"),
        raw_row.get("supports_tools"),
        raw_row.get("supports_function_calling"),
        raw_row.get("supports_tool_use"),
        raw_row.get("function_calling"),
        raw_row.get("tool_use"),
        caps.get("tools"),
        caps.get("tool_use"),
        caps.get("function_calling"),
        caps.get("tool_calling"),
        model_info.get("supports_function_calling"),
        model_info.get("supports_tools"),
    ):
        tools = _coerce_capability_bool(candidate)
        if tools is not None:
            break
    if tools is None and isinstance(supported_params, list):
        lowered = {str(p).lower() for p in supported_params}
        if lowered:
            tools = "tools" in lowered or "tool_choice" in lowered or "functions" in lowered

    thinking: Optional[bool] = None
    for candidate in (
        raw_row.get("thinking"),
        raw_row.get("supports_thinking"),
        raw_row.get("supports_reasoning"),
        raw_row.get("reasoning"),
        caps.get("thinking"),
        caps.get("reasoning"),
        caps.get("extended_thinking"),
        model_info.get("supports_reasoning"),
        model_info.get("supports_thinking"),
    ):
        thinking = _coerce_capability_bool(candidate)
        if thinking is not None:
            break
    if thinking is None:
        efforts = raw_row.get("reasoning_efforts") or raw_row.get("supported_reasoning_efforts")
        if isinstance(efforts, list) and len(efforts) > 0:
            thinking = True
    if thinking is None and isinstance(supported_params, list):
        lowered = {str(p).lower() for p in supported_params}
        if any(k in lowered for k in ("reasoning", "include_reasoning", "reasoning_effort", "thinking")):
            thinking = True

    return {
        "id": model_id,
        "name": name,
        "description": description,
        "context_window": context_window,
        "vision": vision,
        "tools": tools,
        "thinking": thinking,
    }


def _infer_context_from_slug(slug: str) -> Optional[int]:
    if match := _CTX_M_RE.search(slug):
        return int(match.group(1)) * 1_000_000
    if match := _CTX_K_RE.search(slug):
        val = int(match.group(1))
        return 200_000 if val == 200 else val * 1024
    return None


def resolve_known_metadata(model_id: str, provider: Optional[str] = None) -> Dict[str, Any]:
    """Resolve known model metadata from MODEL_CATALOG, family rules, and ID heuristics."""
    slug = normalize_slug(model_id)
    display_name = humanize_model_name(model_id)
    allows_tools = model_supports_tool_calls(model_id)
    has_thinking_tag = ":thinking" in (model_id or "").lower()

    # 1. Exact or slug match in Aryama's built-in catalog
    for entry in MODEL_CATALOG:
        if entry.model_name == model_id or normalize_slug(entry.model_name) == slug:
            return {
                "name": entry.name,
                "context_window": entry.context_window,
                "vision": entry.supports_vision,
                "tools": bool(entry.supports_tools and allows_tools),
                "thinking": bool(entry.supports_thinking or has_thinking_tag),
            }

    # 2. Built-in family rules
    for pattern, meta in FAMILY_RULES:
        if pattern.search(slug):
            resolved = dict(meta)
            resolved["name"] = display_name
            if not allows_tools:
                resolved["tools"] = False
            if has_thinking_tag:
                resolved["thinking"] = True
            return resolved

    # 3. ID-based heuristics + provider-level safe defaults
    inferred_ctx = _infer_context_from_slug(slug)
    return {
        "name": display_name,
        "context_window": inferred_ctx or DEFAULT_CONTEXT_WINDOW,
        "vision": bool(_VISION_HINT_RE.search(slug) or provider in {"anthropic", "gemini"}),
        "tools": bool(provider in {"anthropic", "gemini", "openai"} and allows_tools),
        "thinking": bool(_THINKING_HINT_RE.search(slug) or has_thinking_tag or provider == "gemini"),
    }


def enrich_discovered_model(provider: str, raw_row: Any) -> Optional[Dict[str, Any]]:
    """Combine live `/models` metadata with known-model fallbacks into one clean dict."""
    extracted = extract_discovered_metadata(provider, raw_row)
    if extracted is None:
        return None

    known = resolve_known_metadata(extracted["id"], provider=provider)
    allows_tools = model_supports_tool_calls(extracted["id"])
    raw_tools = extracted["tools"] if extracted["tools"] is not None else bool(known.get("tools", False))

    result: Dict[str, Any] = {
        "id": extracted["id"],
        "name": extracted["name"] or known.get("name") or extracted["id"],
        "context_window": extracted["context_window"] or known.get("context_window") or DEFAULT_CONTEXT_WINDOW,
        "vision": extracted["vision"] if extracted["vision"] is not None else bool(known.get("vision", False)),
        "tools": bool(raw_tools and allows_tools),
        "thinking": extracted["thinking"] if extracted["thinking"] is not None else bool(known.get("thinking", False)),
    }
    if extracted["description"]:
        result["description"] = extracted["description"]
    return result
