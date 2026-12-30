"""Model metadata extraction and fallback registry for connected provider integrations.

Resolution waterfall (highest priority first):
1. Live metadata returned by the provider's `GET /models` endpoint (Gemini, OpenRouter,
   Together, Fireworks, Groq, vLLM, LiteLLM, etc.).
2. Aryama's built-in `MODEL_CATALOG` exact match.
3. Built-in family/model registry (covers OpenAI, Anthropic, Gemini, DeepSeek, Llama,
   Qwen, Mistral, Grok, Nemotron, Kimi, GLM — essential for providers like OpenAI and
   Anthropic whose `/models` endpoints omit context_window/capabilities).
4. Provider-level safe defaults.
"""

from __future__ import annotations

import re
from typing import Any, Dict, Optional

from app.providers.catalog import MODEL_CATALOG

DEFAULT_CONTEXT_WINDOW = 32768
MIN_CONTEXT_WINDOW = 1024
MAX_CONTEXT_WINDOW = 10_000_000

# Ordered from most specific to most general. Matched against the lowercased model slug
# (with optional leading `provider/` prefix stripped).
_FAMILY_RULES: list[tuple[re.Pattern[str], Dict[str, Any]]] = [
    # OpenAI
    (re.compile(r"^gpt-5(?:\.\d+)?(?:-[\w.-]+)?$"), {"context_window": 400_000, "vision": True, "tools": True, "thinking": True}),
    (re.compile(r"^gpt-4\.1(?:-[\w.-]+)?$"), {"context_window": 1_047_576, "vision": True, "tools": True, "thinking": False}),
    (re.compile(r"^gpt-4o(?:-[\w.-]+)?$"), {"context_window": 128_000, "vision": True, "tools": True, "thinking": False}),
    (re.compile(r"^gpt-4-turbo(?:-[\w.-]+)?$"), {"context_window": 128_000, "vision": True, "tools": True, "thinking": False}),
    (re.compile(r"^gpt-4(?:-\d{4})?$"), {"context_window": 8_192, "vision": False, "tools": True, "thinking": False}),
    (re.compile(r"^gpt-3\.5-turbo"), {"context_window": 16_385, "vision": False, "tools": True, "thinking": False}),
    (re.compile(r"^o4-mini"), {"context_window": 200_000, "vision": True, "tools": True, "thinking": True}),
    (re.compile(r"^o3-mini"), {"context_window": 200_000, "vision": False, "tools": True, "thinking": True}),
    (re.compile(r"^o3(?:-[\w.-]+)?$"), {"context_window": 200_000, "vision": True, "tools": True, "thinking": True}),
    (re.compile(r"^o1-mini"), {"context_window": 128_000, "vision": False, "tools": False, "thinking": True}),
    (re.compile(r"^o1(?:-[\w.-]+)?$"), {"context_window": 200_000, "vision": True, "tools": True, "thinking": True}),
    (re.compile(r"^gpt-oss"), {"context_window": 131_072, "vision": False, "tools": True, "thinking": True}),
    # Anthropic Claude
    (re.compile(r"^claude-(?:opus|sonnet|haiku)-[4-9]"), {"context_window": 200_000, "vision": True, "tools": True, "thinking": True}),
    (re.compile(r"^claude-[4-9]"), {"context_window": 200_000, "vision": True, "tools": True, "thinking": True}),
    (re.compile(r"^claude-3[.-]7"), {"context_window": 200_000, "vision": True, "tools": True, "thinking": True}),
    (re.compile(r"^claude-3[.-]5"), {"context_window": 200_000, "vision": True, "tools": True, "thinking": False}),
    (re.compile(r"^claude-3(?:-[\w.-]+)?$"), {"context_window": 200_000, "vision": True, "tools": True, "thinking": False}),
    # Google Gemini
    (re.compile(r"^gemini-(?:2\.5|3(?:\.\d+)?|4(?:\.\d+)?)"), {"context_window": 1_048_576, "vision": True, "tools": True, "thinking": True}),
    (re.compile(r"^gemini-2\.0-flash-thinking"), {"context_window": 1_048_576, "vision": True, "tools": True, "thinking": True}),
    (re.compile(r"^gemini-(?:1\.5|2\.0)"), {"context_window": 1_048_576, "vision": True, "tools": True, "thinking": False}),
    (re.compile(r"^gemma-3"), {"context_window": 131_072, "vision": True, "tools": True, "thinking": False}),
    # DeepSeek
    (re.compile(r"^deepseek-(?:r1|reasoner)"), {"context_window": 131_072, "vision": False, "tools": True, "thinking": True}),
    (re.compile(r"^deepseek-(?:v3|chat)"), {"context_window": 131_072, "vision": False, "tools": True, "thinking": False}),
    # Meta Llama
    (re.compile(r"^llama-4"), {"context_window": 1_048_576, "vision": True, "tools": True, "thinking": False}),
    (re.compile(r"^llama-3\.2.*vision"), {"context_window": 131_072, "vision": True, "tools": True, "thinking": False}),
    (re.compile(r"^llama-3\.[123]"), {"context_window": 131_072, "vision": False, "tools": True, "thinking": False}),
    # Qwen
    (re.compile(r"^qwq"), {"context_window": 131_072, "vision": False, "tools": True, "thinking": True}),
    (re.compile(r"^qwen3.*vl"), {"context_window": 131_072, "vision": True, "tools": True, "thinking": True}),
    (re.compile(r"^qwen3"), {"context_window": 131_072, "vision": False, "tools": True, "thinking": True}),
    (re.compile(r"^qwen2\.5.*vl"), {"context_window": 131_072, "vision": True, "tools": True, "thinking": False}),
    (re.compile(r"^qwen2\.5"), {"context_window": 131_072, "vision": False, "tools": True, "thinking": False}),
    # xAI Grok
    (re.compile(r"^grok-4"), {"context_window": 256_000, "vision": True, "tools": True, "thinking": True}),
    (re.compile(r"^grok-3-mini"), {"context_window": 131_072, "vision": False, "tools": True, "thinking": True}),
    (re.compile(r"^grok-3"), {"context_window": 131_072, "vision": True, "tools": True, "thinking": False}),
    # Mistral / Pixtral
    (re.compile(r"^pixtral"), {"context_window": 131_072, "vision": True, "tools": True, "thinking": False}),
    (re.compile(r"^mistral-(?:large|medium|small)|^codestral"), {"context_window": 131_072, "vision": False, "tools": True, "thinking": False}),
    # NVIDIA Nemotron / Moonshot Kimi / Zhipu GLM
    (re.compile(r"^nemotron.*vl"), {"context_window": 131_072, "vision": True, "tools": True, "thinking": True}),
    (re.compile(r"^nemotron"), {"context_window": 131_072, "vision": False, "tools": True, "thinking": True}),
    (re.compile(r"^kimi-k2"), {"context_window": 131_072, "vision": False, "tools": True, "thinking": True}),
    (re.compile(r"^glm-[45]"), {"context_window": 131_072, "vision": False, "tools": True, "thinking": True}),
]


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


def _coerce_bool(value: Any) -> Optional[bool]:
    if isinstance(value, bool):
        return value
    return None


def _normalize_slug(model_id: str) -> str:
    slug = (model_id or "").strip().lower()
    if "/" in slug:
        slug = slug.rsplit("/", 1)[-1]
    if ":" in slug:
        slug = slug.split(":", 1)[0]
    return slug


def _clean_text(value: Any, max_len: int) -> Optional[str]:
    if not isinstance(value, str):
        return None
    cleaned = " ".join(value.split()).strip()
    if not cleaned:
        return None
    return cleaned[:max_len]


def extract_discovered_metadata(provider: str, raw_row: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    """Extract normalized metadata directly from one provider `/models` entry."""
    if not isinstance(raw_row, dict):
        return None

    raw_id = raw_row.get("id") or raw_row.get("name")
    if not isinstance(raw_id, str) or not (0 < len(raw_id) <= 200):
        return None
    model_id = raw_id.removeprefix("models/") if provider == "gemini" else raw_id

    # Display name (ignore raw `models/...` paths or exact duplicate of id)
    raw_name = (
        raw_row.get("displayName")
        or raw_row.get("display_name")
        or (raw_row.get("name") if raw_row.get("id") else None)
    )
    name = _clean_text(raw_name, 120)
    if name and (name == model_id or name.startswith("models/")):
        name = None

    description = _clean_text(raw_row.get("description"), 240)

    # Context window across Gemini, OpenRouter, Together, Groq, vLLM, LiteLLM, etc.
    top_provider = raw_row.get("top_provider") if isinstance(raw_row.get("top_provider"), dict) else {}
    context_window = None
    for candidate in (
        raw_row.get("inputTokenLimit"),
        raw_row.get("context_window"),
        raw_row.get("context_length"),
        raw_row.get("max_model_len"),
        raw_row.get("max_context_length"),
        raw_row.get("max_input_tokens"),
        top_provider.get("context_length"),
    ):
        context_window = _coerce_context_window(candidate)
        if context_window is not None:
            break

    # Capabilities from architecture / supported_parameters / capabilities dicts
    caps = raw_row.get("capabilities") if isinstance(raw_row.get("capabilities"), dict) else {}
    arch = raw_row.get("architecture") if isinstance(raw_row.get("architecture"), dict) else {}
    input_modalities = (
        arch.get("input_modalities")
        or raw_row.get("input_modalities")
        or raw_row.get("modalities")
    )
    supported_params = raw_row.get("supported_parameters")

    vision: Optional[bool] = None
    for candidate in (raw_row.get("vision"), raw_row.get("supports_vision"), caps.get("vision")):
        vision = _coerce_bool(candidate)
        if vision is not None:
            break
    if vision is None and isinstance(input_modalities, list):
        lowered = {str(m).lower() for m in input_modalities}
        if lowered:
            vision = "image" in lowered or "vision" in lowered

    tools: Optional[bool] = None
    for candidate in (
        raw_row.get("tools"),
        raw_row.get("supports_tools"),
        raw_row.get("supports_function_calling"),
        caps.get("tools"),
        caps.get("function_calling"),
    ):
        tools = _coerce_bool(candidate)
        if tools is not None:
            break
    if tools is None and isinstance(supported_params, list):
        lowered = {str(p).lower() for p in supported_params}
        if lowered:
            tools = "tools" in lowered or "tool_choice" in lowered

    thinking: Optional[bool] = None
    for candidate in (
        raw_row.get("thinking"),
        raw_row.get("supports_thinking"),
        raw_row.get("supports_reasoning"),
        caps.get("reasoning"),
        caps.get("thinking"),
    ):
        thinking = _coerce_bool(candidate)
        if thinking is not None:
            break
    if thinking is None and isinstance(supported_params, list):
        lowered = {str(p).lower() for p in supported_params}
        if "reasoning" in lowered or "include_reasoning" in lowered:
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


def resolve_known_metadata(model_id: str, provider: Optional[str] = None) -> Dict[str, Any]:
    """Resolve known model metadata from MODEL_CATALOG and built-in family rules."""
    slug = _normalize_slug(model_id)

    # 1. Exact or slug match in Aryama's built-in catalog
    for entry in MODEL_CATALOG:
        if entry.model_name == model_id or _normalize_slug(entry.model_name) == slug:
            return {
                "name": entry.name,
                "context_window": entry.context_window,
                "vision": entry.supports_vision,
                "tools": entry.supports_tools,
                "thinking": entry.supports_thinking,
            }

    # 2. Built-in family rules
    for pattern, meta in _FAMILY_RULES:
        if pattern.search(slug):
            return dict(meta)

    # 3. Provider-level safe defaults
    return {
        "context_window": DEFAULT_CONTEXT_WINDOW,
        "vision": provider in {"anthropic", "gemini"},
        "tools": provider in {"anthropic", "gemini", "openai"},
        "thinking": provider == "gemini",
    }


def enrich_discovered_model(provider: str, raw_row: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    """Combine live `/models` metadata with known-model fallbacks into one clean dict."""
    extracted = extract_discovered_metadata(provider, raw_row)
    if extracted is None:
        return None

    known = resolve_known_metadata(extracted["id"], provider=provider)
    result: Dict[str, Any] = {
        "id": extracted["id"],
        "name": extracted["name"] or known.get("name") or extracted["id"],
        "context_window": extracted["context_window"] or known.get("context_window") or DEFAULT_CONTEXT_WINDOW,
        "vision": extracted["vision"] if extracted["vision"] is not None else bool(known.get("vision", False)),
        "tools": extracted["tools"] if extracted["tools"] is not None else bool(known.get("tools", False)),
        "thinking": extracted["thinking"] if extracted["thinking"] is not None else bool(known.get("thinking", False)),
    }
    if extracted["description"]:
        result["description"] = extracted["description"]
    return result
