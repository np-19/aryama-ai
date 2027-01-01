"""Static model family registry, slug normalization, and display name humanization."""

from __future__ import annotations

import re
from typing import Any, Dict, List, Tuple

# Ordered from most specific to most general. Matched against the normalized slug.
FAMILY_RULES: List[Tuple[re.Pattern[str], Dict[str, Any]]] = [
    (re.compile(r"cosmos-reason"), {"context_window": 131_072, "vision": True, "tools": False, "thinking": True}),
    # NVIDIA Nemotron (must precede Meta Llama so `llama-3.3-nemotron-*` matches here)
    (re.compile(r"nemotron.*(?:vl|vision)"), {"context_window": 131_072, "vision": True, "tools": True, "thinking": True}),
    (re.compile(r"nemotron"), {"context_window": 131_072, "vision": False, "tools": True, "thinking": True}),

    # OpenAI
    (re.compile(r"^gpt-5\.4-(?:mini|nano)(?:-[\w.-]+)?$"), {"context_window": 400_000, "vision": True, "tools": True, "thinking": True}),
    (re.compile(r"^gpt-5(?:\.\d+)?-chat(?:-[\w.-]+)?$"), {"context_window": 128_000, "vision": True, "tools": True, "thinking": False}),
    (re.compile(r"^gpt-5\.4(?:-(?:pro|codex))?(?:-[\w.-]+)?$"), {"context_window": 1_050_000, "vision": True, "tools": True, "thinking": True}),
    (re.compile(r"^gpt-5(?:\.\d+)?(?:-[\w.-]+)?$"), {"context_window": 400_000, "vision": True, "tools": True, "thinking": True}),
    (re.compile(r"^gpt-4\.5(?:-[\w.-]+)?$"), {"context_window": 128_000, "vision": True, "tools": True, "thinking": False}),
    (re.compile(r"^gpt-4\.1(?:-[\w.-]+)?$"), {"context_window": 1_047_576, "vision": True, "tools": True, "thinking": False}),
    (re.compile(r"^chatgpt-4o(?:-[\w.-]+)?$"), {"context_window": 128_000, "vision": True, "tools": False, "thinking": False}),
    (re.compile(r"^gpt-4o(?:-[\w.-]+)?$"), {"context_window": 128_000, "vision": True, "tools": True, "thinking": False}),
    (re.compile(r"^gpt-4-(?:turbo|vision)(?:-[\w.-]+)?$"), {"context_window": 128_000, "vision": True, "tools": True, "thinking": False}),
    (re.compile(r"^gpt-4-(?:0125|1106)-preview$"), {"context_window": 128_000, "vision": False, "tools": True, "thinking": False}),
    (re.compile(r"^gpt-4-32k(?:-\d{4})?$"), {"context_window": 32_768, "vision": False, "tools": True, "thinking": False}),
    (re.compile(r"^gpt-4(?:-\d{4})?$"), {"context_window": 8_192, "vision": False, "tools": True, "thinking": False}),
    (re.compile(r"^gpt-3\.5-turbo"), {"context_window": 16_385, "vision": False, "tools": True, "thinking": False}),
    (re.compile(r"^o4-mini"), {"context_window": 200_000, "vision": True, "tools": True, "thinking": True}),
    (re.compile(r"^o3-mini"), {"context_window": 200_000, "vision": False, "tools": True, "thinking": True}),
    (re.compile(r"^o3(?:-[\w.-]+)?$"), {"context_window": 200_000, "vision": True, "tools": True, "thinking": True}),
    (re.compile(r"^o1-(?:mini|preview)"), {"context_window": 128_000, "vision": False, "tools": False, "thinking": True}),
    (re.compile(r"^o1(?:-[\w.-]+)?$"), {"context_window": 200_000, "vision": True, "tools": True, "thinking": True}),
    (re.compile(r"^codex-mini"), {"context_window": 200_000, "vision": True, "tools": True, "thinking": True}),
    (re.compile(r"^gpt-oss"), {"context_window": 131_072, "vision": False, "tools": True, "thinking": True}),

    # Anthropic Claude
    (re.compile(r"^claude-(?:opus|sonnet|haiku)-[4-9]"), {"context_window": 200_000, "vision": True, "tools": True, "thinking": True}),
    (re.compile(r"^claude-[4-9]"), {"context_window": 200_000, "vision": True, "tools": True, "thinking": True}),
    (re.compile(r"^claude-3[.-]7"), {"context_window": 200_000, "vision": True, "tools": True, "thinking": True}),
    (re.compile(r"^claude-3[.-]5-haiku"), {"context_window": 200_000, "vision": False, "tools": True, "thinking": False}),
    (re.compile(r"^claude-3[.-]5"), {"context_window": 200_000, "vision": True, "tools": True, "thinking": False}),
    (re.compile(r"^claude-3(?:-[\w.-]+)?$"), {"context_window": 200_000, "vision": True, "tools": True, "thinking": False}),
    (re.compile(r"^claude-2[.-]1"), {"context_window": 200_000, "vision": False, "tools": False, "thinking": False}),
    (re.compile(r"^claude-2"), {"context_window": 100_000, "vision": False, "tools": False, "thinking": False}),

    # Google Gemini & Gemma
    (re.compile(r"^gemini-.*(?:image|tts)"), {"context_window": 32_768, "vision": True, "tools": False, "thinking": False}),
    (re.compile(r"^gemini-1\.5-pro"), {"context_window": 2_097_152, "vision": True, "tools": True, "thinking": False}),
    (re.compile(r"^gemini-(?:2\.5|3(?:\.\d+)?|4(?:\.\d+)?)"), {"context_window": 1_048_576, "vision": True, "tools": True, "thinking": True}),
    (re.compile(r"^gemini-2\.0-flash-thinking"), {"context_window": 1_048_576, "vision": True, "tools": True, "thinking": True}),
    (re.compile(r"^gemini-(?:1\.5|2\.0)"), {"context_window": 1_048_576, "vision": True, "tools": True, "thinking": False}),
    (re.compile(r"^gemini-(?:pro|flash)(?:-lite)?-latest$"), {"context_window": 1_048_576, "vision": True, "tools": True, "thinking": True}),
    (re.compile(r"^gemini-exp"), {"context_window": 1_048_576, "vision": True, "tools": True, "thinking": False}),
    (re.compile(r"^gemini-(?:1\.0-)?pro"), {"context_window": 32_768, "vision": False, "tools": True, "thinking": False}),
    (re.compile(r"^learnlm"), {"context_window": 1_048_576, "vision": True, "tools": False, "thinking": False}),
    (re.compile(r"^gemma-?3(?:n|-1b)"), {"context_window": 32_768, "vision": False, "tools": False, "thinking": False}),
    (re.compile(r"^gemma-?3"), {"context_window": 131_072, "vision": True, "tools": True, "thinking": False}),
    (re.compile(r"^gemma-?2"), {"context_window": 8_192, "vision": False, "tools": False, "thinking": False}),

    # DeepSeek
    (re.compile(r"^deepseek-(?:r1|reasoner)"), {"context_window": 131_072, "vision": False, "tools": True, "thinking": True}),
    (re.compile(r"^deepseek-v3\.[12]"), {"context_window": 131_072, "vision": False, "tools": True, "thinking": True}),
    (re.compile(r"^deepseek-(?:v3|v2\.5|chat|coder-v2)"), {"context_window": 131_072, "vision": False, "tools": True, "thinking": False}),
    (re.compile(r"^deepseek-vl"), {"context_window": 32_768, "vision": True, "tools": False, "thinking": False}),
    (re.compile(r"^deepseek-coder"), {"context_window": 16_384, "vision": False, "tools": False, "thinking": False}),

    # Meta Llama
    (re.compile(r"^llama-?4"), {"context_window": 1_048_576, "vision": True, "tools": True, "thinking": False}),
    (re.compile(r"^llama-?3\.2.*(?:vision|11b|90b)"), {"context_window": 131_072, "vision": True, "tools": True, "thinking": False}),
    (re.compile(r"^llama-?3\.[123]"), {"context_window": 131_072, "vision": False, "tools": True, "thinking": False}),
    (re.compile(r"^llama-?3(?:\.0)?(?:-|$)"), {"context_window": 8_192, "vision": False, "tools": True, "thinking": False}),
    (re.compile(r"^llama-?2"), {"context_window": 4_096, "vision": False, "tools": False, "thinking": False}),
    (re.compile(r"^codellama"), {"context_window": 16_384, "vision": False, "tools": False, "thinking": False}),

    # Alibaba Qwen
    (re.compile(r"^qwq"), {"context_window": 131_072, "vision": False, "tools": True, "thinking": True}),
    (re.compile(r"^qvq"), {"context_window": 131_072, "vision": True, "tools": False, "thinking": True}),
    (re.compile(r"^qwen-?3\.5"), {"context_window": 262_144, "vision": True, "tools": True, "thinking": True}),
    (re.compile(r"^qwen-?3-coder"), {"context_window": 262_144, "vision": False, "tools": True, "thinking": False}),
    (re.compile(r"^qwen-?3.*(?:vl|omni)"), {"context_window": 262_144, "vision": True, "tools": True, "thinking": True}),
    (re.compile(r"^qwen-?3.*instruct-2507"), {"context_window": 262_144, "vision": False, "tools": True, "thinking": False}),
    (re.compile(r"^qwen-?3.*thinking-2507"), {"context_window": 262_144, "vision": False, "tools": True, "thinking": True}),
    (re.compile(r"^qwen-?3"), {"context_window": 131_072, "vision": False, "tools": True, "thinking": True}),
    (re.compile(r"^qwen-?2\.5.*(?:vl|omni)"), {"context_window": 131_072, "vision": True, "tools": True, "thinking": False}),
    (re.compile(r"^qwen-?2\.5"), {"context_window": 131_072, "vision": False, "tools": True, "thinking": False}),
    (re.compile(r"^qwen-?2(?:\.0)?-vl"), {"context_window": 32_768, "vision": True, "tools": False, "thinking": False}),
    (re.compile(r"^qwen-?(?:2(?:\.0)?|max|plus|turbo|long)"), {"context_window": 131_072, "vision": False, "tools": True, "thinking": False}),

    # xAI Grok
    (re.compile(r"^grok-4.*fast"), {"context_window": 2_000_000, "vision": True, "tools": True, "thinking": True}),
    (re.compile(r"^grok-code-fast"), {"context_window": 256_000, "vision": False, "tools": True, "thinking": True}),
    (re.compile(r"^grok-4"), {"context_window": 256_000, "vision": True, "tools": True, "thinking": True}),
    (re.compile(r"^grok-3-mini"), {"context_window": 131_072, "vision": False, "tools": True, "thinking": True}),
    (re.compile(r"^grok-3"), {"context_window": 131_072, "vision": True, "tools": True, "thinking": False}),
    (re.compile(r"^grok-2-vision"), {"context_window": 32_768, "vision": True, "tools": True, "thinking": False}),
    (re.compile(r"^grok-2"), {"context_window": 131_072, "vision": False, "tools": True, "thinking": False}),

    # Mistral / Pixtral / Magistral / Devstral / Codestral / Mixtral / Ministral
    (re.compile(r"^magistral"), {"context_window": 128_000, "vision": False, "tools": True, "thinking": True}),
    (re.compile(r"^pixtral"), {"context_window": 131_072, "vision": True, "tools": True, "thinking": False}),
    (re.compile(r"^mistral-large-(?:3|2512)"), {"context_window": 262_144, "vision": True, "tools": True, "thinking": False}),
    (re.compile(r"^mistral-(?:medium-3|small-3\.[12]|small-250[36])"), {"context_window": 131_072, "vision": True, "tools": True, "thinking": False}),
    (re.compile(r"^codestral"), {"context_window": 262_144, "vision": False, "tools": True, "thinking": False}),
    (re.compile(r"^devstral|^mistral-(?:large|medium|small|nemo)|^ministral"), {"context_window": 131_072, "vision": False, "tools": True, "thinking": False}),
    (re.compile(r"^mixtral-8x22b"), {"context_window": 65_536, "vision": False, "tools": True, "thinking": False}),
    (re.compile(r"^mixtral-8x7b|^mistral-7b"), {"context_window": 32_768, "vision": False, "tools": True, "thinking": False}),

    # Moonshot Kimi / Zhipu GLM / MiniMax
    (re.compile(r"^kimi-k2\.5"), {"context_window": 262_144, "vision": True, "tools": True, "thinking": True}),
    (re.compile(r"^kimi-k2-thinking"), {"context_window": 262_144, "vision": False, "tools": True, "thinking": True}),
    (re.compile(r"^kimi-k2.*0905"), {"context_window": 262_144, "vision": False, "tools": True, "thinking": False}),
    (re.compile(r"^kimi-k2"), {"context_window": 131_072, "vision": False, "tools": True, "thinking": True}),
    (re.compile(r"^kimi-vl"), {"context_window": 131_072, "vision": True, "tools": False, "thinking": True}),
    (re.compile(r"^moonshot-v1-128k"), {"context_window": 131_072, "vision": False, "tools": True, "thinking": False}),
    (re.compile(r"^moonshot-v1-32k"), {"context_window": 32_768, "vision": False, "tools": True, "thinking": False}),
    (re.compile(r"^moonshot-v1-8k"), {"context_window": 8_192, "vision": False, "tools": True, "thinking": False}),
    (re.compile(r"^glm-(?:4\.[567]|5).*v(?:$|[-.])"), {"context_window": 131_072, "vision": True, "tools": True, "thinking": True}),
    (re.compile(r"^glm-(?:4\.[67]|5)"), {"context_window": 200_000, "vision": False, "tools": True, "thinking": True}),
    (re.compile(r"^glm-4\.5"), {"context_window": 131_072, "vision": False, "tools": True, "thinking": True}),
    (re.compile(r"^glm-4v"), {"context_window": 131_072, "vision": True, "tools": False, "thinking": False}),
    (re.compile(r"^glm-4"), {"context_window": 131_072, "vision": False, "tools": True, "thinking": False}),
    (re.compile(r"^minimax-m1"), {"context_window": 1_000_000, "vision": False, "tools": True, "thinking": True}),
    (re.compile(r"^minimax-m2"), {"context_window": 204_800, "vision": False, "tools": True, "thinking": True}),
    (re.compile(r"^minimax-01"), {"context_window": 1_000_000, "vision": True, "tools": True, "thinking": False}),

    # Cohere / Amazon Nova / Microsoft Phi / Perplexity Sonar / Other major families
    (re.compile(r"^command-a-vision"), {"context_window": 131_072, "vision": True, "tools": True, "thinking": False}),
    (re.compile(r"^command-a-reasoning"), {"context_window": 262_144, "vision": False, "tools": True, "thinking": True}),
    (re.compile(r"^command-a"), {"context_window": 262_144, "vision": False, "tools": True, "thinking": False}),
    (re.compile(r"^command-r"), {"context_window": 131_072, "vision": False, "tools": True, "thinking": False}),
    (re.compile(r"^nova-premier"), {"context_window": 1_000_000, "vision": True, "tools": True, "thinking": False}),
    (re.compile(r"^nova-(?:pro|lite)"), {"context_window": 300_000, "vision": True, "tools": True, "thinking": False}),
    (re.compile(r"^nova-micro"), {"context_window": 128_000, "vision": False, "tools": True, "thinking": False}),
    (re.compile(r"^phi-(?:4-multimodal|3(?:\.5)?-vision)"), {"context_window": 131_072, "vision": True, "tools": True, "thinking": False}),
    (re.compile(r"^phi-4-reasoning"), {"context_window": 32_768, "vision": False, "tools": False, "thinking": True}),
    (re.compile(r"^phi-4"), {"context_window": 16_384, "vision": False, "tools": True, "thinking": False}),
    (re.compile(r"^phi-3\.5"), {"context_window": 131_072, "vision": False, "tools": False, "thinking": False}),
    (re.compile(r"^sonar-(?:deep-research|reasoning)"), {"context_window": 128_000, "vision": False, "tools": False, "thinking": True}),
    (re.compile(r"^sonar-pro"), {"context_window": 200_000, "vision": True, "tools": False, "thinking": False}),
    (re.compile(r"^sonar"), {"context_window": 128_000, "vision": True, "tools": False, "thinking": False}),
    (re.compile(r"^step-3"), {"context_window": 262_144, "vision": False, "tools": True, "thinking": True}),
    (re.compile(r"^step-2"), {"context_window": 131_072, "vision": False, "tools": True, "thinking": False}),
    (re.compile(r"^jamba-(?:1\.5|large|mini)"), {"context_window": 256_000, "vision": False, "tools": True, "thinking": False}),
    (re.compile(r"^hermes-[34]"), {"context_window": 131_072, "vision": False, "tools": True, "thinking": False}),
    (re.compile(r"^granite-3"), {"context_window": 131_072, "vision": False, "tools": True, "thinking": False}),
    (re.compile(r"^internvl"), {"context_window": 32_768, "vision": True, "tools": False, "thinking": False}),
]

_VENDOR_PREFIX_RE = re.compile(
    r"^(?:(?:us|eu|ap|global)\.)?(?:anthropic|openai|google|meta|mistral|amazon|cohere|deepseek|ai21|xai)\."
)
_FIREWORKS_VER_RE = re.compile(r"-v(\d+)p(\d+)")
_COMPACT_P_VER_RE = re.compile(r"(\d+)p(\d+)")
_HYPHENLESS_FAMILY_RE = re.compile(r"^(llama|qwen|gemma|phi|mistral|glm|grok)(\d+(?:\.\d+)?)$")
_DATE_DASH_RE = re.compile(r"^(\d{4}-\d{2}-\d{2})$")
_DATE_COMPACT_RE = re.compile(r"^(\d{4})(\d{2})(\d{2})$")
_SIZE_TOKEN_RE = re.compile(r"^(\d+(?:\.\d+)?[bmk]|a\d+b|\d+x\d+b)$", re.IGNORECASE)
_VERSION_TOKEN_RE = re.compile(r"^v\d+(?:\.\d+)*$", re.IGNORECASE)

_TOKEN_MAP = {
    "gpt": "GPT",
    "chatgpt": "ChatGPT",
    "oss": "OSS",
    "vl": "VL",
    "r1": "R1",
    "r2": "R2",
    "glm": "GLM",
    "ai": "AI",
    "qwq": "QwQ",
    "qvq": "QVQ",
    "tts": "TTS",
    "ocr": "OCR",
    "moe": "MoE",
    "deepseek": "DeepSeek",
    "minimax": "MiniMax",
    "codellama": "CodeLlama",
    "codestral": "Codestral",
    "devstral": "Devstral",
    "magistral": "Magistral",
    "ministral": "Ministral",
    "mixtral": "Mixtral",
    "pixtral": "Pixtral",
    "nemotron": "Nemotron",
    "internvl": "InternVL",
    "learnlm": "LearnLM",
    "o1": "o1",
    "o3": "o3",
    "o4": "o4",
}


def normalize_slug(model_id: str) -> str:
    """Normalize a provider model ID into a comparable lowercase slug."""
    slug = (model_id or "").strip().lower()
    if slug.startswith("ft:"):
        parts = slug.split(":", 2)
        if len(parts) > 1 and parts[1]:
            slug = parts[1]
    if "/" in slug:
        slug = slug.rsplit("/", 1)[-1]
    if ":" in slug:
        slug = slug.split(":", 1)[0]
    slug = _VENDOR_PREFIX_RE.sub("", slug)
    slug = re.sub(r"^meta-(?=llama)", "", slug)
    slug = _FIREWORKS_VER_RE.sub(r"-\1.\2", slug)
    slug = _COMPACT_P_VER_RE.sub(r"\1.\2", slug)
    return slug


def _format_token(token: str) -> str:
    low = token.lower()
    if low in _TOKEN_MAP:
        return _TOKEN_MAP[low]
    if match := _HYPHENLESS_FAMILY_RE.match(low):
        family = _TOKEN_MAP.get(match.group(1), match.group(1).title())
        return f"{family} {match.group(2)}"
    if _SIZE_TOKEN_RE.match(low) or _VERSION_TOKEN_RE.match(low):
        return low.upper()
    if re.match(r"^(?:4o|k\d+(?:\.\d+)?|m\d+(?:\.\d+)?)$", low):
        return low.upper() if low[0] in {"k", "m"} else low
    if re.match(r"^\d+(?:\.\d+)?$", low):
        return low
    return token.title() if token.islower() or token.isupper() else token


def humanize_model_name(model_id: str) -> str:
    """Convert a raw model ID into a clean, readable display name."""
    slug = normalize_slug(model_id)
    if not slug:
        return (model_id or "").strip()[:120]

    # Preserve YYYY-MM-DD dates as single tokens before splitting on '-'
    protected = re.sub(r"(\d{4})-(\d{2})-(\d{2})", r"\1_\2_\3", slug)
    raw_parts = [p for p in re.split(r"[-_]+", protected) if p]
    # Rejoin YYYY_MM_DD dates that were split above
    parts: List[str] = []
    idx = 0
    while idx < len(raw_parts):
        if (
            idx + 2 < len(raw_parts)
            and re.match(r"^\d{4}$", raw_parts[idx])
            and re.match(r"^\d{2}$", raw_parts[idx + 1])
            and re.match(r"^\d{2}$", raw_parts[idx + 2])
        ):
            parts.append(f"({raw_parts[idx]}-{raw_parts[idx + 1]}-{raw_parts[idx + 2]})")
            idx += 3
        elif match := _DATE_COMPACT_RE.match(raw_parts[idx]):
            year = int(match.group(1))
            if 2020 <= year <= 2035:
                parts.append(f"({match.group(1)}-{match.group(2)}-{match.group(3)})")
            else:
                parts.append(raw_parts[idx])
            idx += 1
        else:
            parts.append(raw_parts[idx])
            idx += 1

    formatted: List[str] = []
    for part in parts:
        if part.startswith("(") and part.endswith(")"):
            formatted.append(part)
        else:
            formatted.append(_format_token(part))

    # Join `GPT` + version/variant with a hyphen (`GPT-4.1 Mini`, `GPT-4o Mini`, `GPT-OSS 120B`)
    if len(formatted) >= 2 and formatted[0] == "GPT":
        second = formatted[1]
        if second == "OSS" or re.match(r"^\d", second):
            formatted = [f"GPT-{second}", *formatted[2:]]

    name = " ".join(formatted).strip()
    name = re.sub(r"\b(Claude(?:\s+(?:Opus|Sonnet|Haiku))?)\s+(\d)\s+(\d)\b", r"\1 \2.\3", name)
    return (name or model_id.strip())[:120]
