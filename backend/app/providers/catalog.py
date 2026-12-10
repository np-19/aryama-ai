from typing import List, Dict, Optional
from pydantic import BaseModel, model_validator
from app.core.config import settings

class ModelSpec(BaseModel):
    id: str
    name: str
    provider: str  # "gemini" | "nvidia" | "openai" | "groq" | "aicredits"
    model_name: str
    description: str
    context_window: int
    supports_vision: bool
    supports_tools: bool
    is_default: bool = False
    connection_id: Optional[str] = None
    # Accepts a thinking mode (fast / balanced / deep). Filled in from the provider and
    # model name when not set.
    supports_thinking: Optional[bool] = None

    @model_validator(mode="after")
    def _fill_supports_thinking(self):
        if self.supports_thinking is None:
            self.supports_thinking = model_supports_thinking(self.provider, self.model_name)
        return self


def model_supports_thinking(provider: str, model_name: str) -> bool:
    # Gemini takes thinking_level; NVIDIA's Nemotron takes enable_thinking/reasoning_budget.
    if provider == "gemini":
        return True
    return provider == "nvidia" and "nemotron" in model_name.lower()


# Gateway-served plain-chat models: sending the tools / tool_choice fields makes
# the endpoint reject the whole request, so they are tool-incompatible everywhere
# (catalog fallback, user connections, and the wire payload).
TOOL_INCOMPATIBLE_MODELS = frozenset({
    "cognitivecomputations/dolphin-mistral-24b-venice-edition",
})


def model_supports_tool_calls(model_name: str) -> bool:
    return model_name.strip().lower() not in TOOL_INCOMPATIBLE_MODELS

# Baseline catalog of known models with rich metadata
MODEL_CATALOG: List[ModelSpec] = [
    # Google Gemini Models
    ModelSpec(
        id="gemini-3.5-flash-lite",
        name="Gemini 3.5 Flash Lite",
        provider="gemini",
        model_name="gemini-3.5-flash-lite",
        description="Fast multimodal reasoning by Google",
        context_window=1048576,
        supports_vision=True,
        supports_tools=True,
        is_default=True
    ),
    ModelSpec(
        id="gemini-3.1-flash-lite",
        name="Gemini 3.1 Flash Lite",
        provider="gemini",
        model_name="gemini-3.1-flash-lite",
        description="Fast multimodal reasoning by Google",
        context_window=1048576,
        supports_vision=True,
        supports_tools=True,
        is_default=True
    ),
    ModelSpec(
        id="gemini-3.8-flash",
        name="Gemini 3.8 Flash",
        provider="gemini",
        model_name="gemini-3.8-flash",
        description="High-speed flagship multimodal model by Google",
        context_window=1048576,
        supports_vision=True,
        supports_tools=True
    ),
    ModelSpec(
        id="gemini-4-hydrogen",
        name="Gemini 4 Hydrogen",
        provider="gemini",
        model_name="gemini-4-hydrogen",
        description="Flagship complex reasoning & code architecture by Google",
        context_window=1048576,
        supports_vision=True,
        supports_tools=True
    ),

    # NVIDIA NIM Models
    ModelSpec(
        id="nim-llama-3.3-70b",
        name="Llama 3.3 70B Instruct",
        provider="nvidia",
        model_name="meta/llama-3.3-70b-instruct",
        description="High-precision open weights hosted on NVIDIA NIM",
        context_window=131072,
        supports_vision=False,
        supports_tools=True
    ),
    ModelSpec(
        id="nim-mistral-large-2",
        name="Mistral Large 2",
        provider="nvidia",
        model_name="mistralai/mistral-large-2-instruct",
        description="Top-tier multilingual & code reasoning via NVIDIA NIM",
        context_window=131072,
        supports_vision=False,
        supports_tools=True
    ),
    ModelSpec(
        id="nim-llama-3.2-11b-vision",
        name="Llama 3.2 11B Vision",
        provider="nvidia",
        model_name="meta/llama-3.2-11b-vision-instruct",
        description="Multimodal visual reasoning hosted on NVIDIA NIM",
        context_window=131072,
        supports_vision=True,
        supports_tools=True
    ),
    ModelSpec(
        id="nvidia-nemotron-3-ultra-550b",
        name="Nemotron 3 Ultra 550B",
        provider="nvidia",
        model_name="nvidia/nemotron-3-ultra-550b-a55b",
        description="NVIDIA flagship 550B ultra reasoning model",
        context_window=131072,
        supports_vision=False,
        supports_tools=True
    ),
    ModelSpec(
        id="nvidia-nemotron-3.5-super-vl-120b",
        name="Nemotron 3.5 Super VL 120B",
        provider="nvidia",
        model_name="nvidia/nemotron-3.5-super-vl-120b-a12b",
        description="NVIDIA frontier multimodal vision-language model",
        context_window=131072,
        supports_vision=True,
        supports_tools=True
    ),

    # OpenAI Models
    ModelSpec(
        id="gpt-4o-mini",
        name="GPT-4o Mini",
        provider="openai",
        model_name="gpt-4o-mini",
        description="Fast multimodal intelligence by OpenAI",
        context_window=128000,
        supports_vision=True,
        supports_tools=True
    ),
    ModelSpec(
        id="gpt-4o",
        name="GPT-4o",
        provider="openai",
        model_name="gpt-4o",
        description="Omni multimodal flagship model by OpenAI",
        context_window=128000,
        supports_vision=True,
        supports_tools=True
    )
]

def _resolve_model_entry(provider: str, model_identifier: str, is_default: bool = False) -> ModelSpec:
    """
    Looks up a model in the catalog by id or model_name. If not found, builds a dynamic ModelSpec.
    """
    clean_id = model_identifier.strip()
    for spec in MODEL_CATALOG:
        if spec.id == clean_id or spec.model_name == clean_id:
            spec_copy = spec.model_copy()
            spec_copy.is_default = is_default
            return spec_copy

    # Dynamic fallback for any custom model configured in .env
    clean_name = clean_id.split("/")[-1].replace("-", " ").title()
    is_vision = "vision" in clean_id.lower() or "vl" in clean_id.lower()
    is_reasoning_only = "r1" in clean_id.lower()
    return ModelSpec(
        id=f"{provider}-{clean_id.replace('/', '-')}",
        name=f"{clean_name} ({provider.upper()})",
        provider=provider,
        model_name=clean_id,
        description=f"{provider.upper()} model: {clean_id}",
        context_window=131072,
        supports_vision=is_vision,
        supports_tools=not is_reasoning_only and model_supports_tool_calls(clean_id),
        is_default=is_default
    )

def get_available_models() -> List[ModelSpec]:
    """
    HYBRID APPROACH:
    Only activates models that are explicitly configured in .env:
    - GEMINI_MODEL (e.g. 'gemini-3.5-flash-lite' or comma-separated)
    - NVIDIA_MODEL (e.g. 'meta/llama-3.3-70b-instruct' or comma-separated)
    - OPENAI_MODEL
    - GROQ_MODEL

    If NVIDIA_MODEL is not set, ZERO NVIDIA models are returned.
    """
    available: List[ModelSpec] = []

    # 1. Google Gemini (active if GEMINI_API_KEY is present)
    if settings.GEMINI_API_KEY:
        gemini_str = settings.GEMINI_MODEL or "gemini-3.5-flash-lite"
        for idx, item in enumerate(gemini_str.split(",")):
            item = item.strip()
            if item:
                available.append(_resolve_model_entry("gemini", item, is_default=(len(available) == 0)))

    # 2. NVIDIA NIM (active ONLY if both NVIDIA_API_KEY and NVIDIA_MODEL are set)
    if settings.NVIDIA_API_KEY and settings.NVIDIA_MODEL:
        for item in settings.NVIDIA_MODEL.split(","):
            item = item.strip()
            if item:
                available.append(_resolve_model_entry("nvidia", item, is_default=(len(available) == 0)))

    # 3. OpenAI (active ONLY if both OPENAI_API_KEY and OPENAI_MODEL are set)
    if settings.OPENAI_API_KEY and settings.OPENAI_MODEL:
        for item in settings.OPENAI_MODEL.split(","):
            item = item.strip()
            if item:
                available.append(_resolve_model_entry("openai", item, is_default=(len(available) == 0)))

    # 4. Groq (active ONLY if both GROQ_API_KEY and GROQ_MODEL are set)
    if settings.GROQ_API_KEY and settings.GROQ_MODEL:
        for item in settings.GROQ_MODEL.split(","):
            item = item.strip()
            if item:
                available.append(_resolve_model_entry("groq", item, is_default=(len(available) == 0)))

    # 5. AI Credits (active ONLY if both AICREDITS_API_KEY and AICREDITS_MODEL are set)
    if settings.AICREDITS_API_KEY and settings.AICREDITS_MODEL:
        for item in settings.AICREDITS_MODEL.split(","):
            item = item.strip()
            if item:
                available.append(_resolve_model_entry("aicredits", item, is_default=(len(available) == 0)))

    # Fallback to default Gemini if available is empty
    if not available:
        default_model = settings.GEMINI_MODEL or "gemini-3.5-flash-lite"
        available.append(_resolve_model_entry("gemini", default_model, is_default=True))

    return available

def find_model_spec(model_id: str) -> Optional[ModelSpec]:
    for spec in get_available_models():
        if spec.id == model_id or spec.model_name == model_id:
            return spec
    for spec in MODEL_CATALOG:
        if spec.id == model_id or spec.model_name == model_id:
            return spec
    return None
