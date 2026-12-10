from typing import Optional
from app.core.config import settings
from app.providers.base import BaseLLMProvider
from app.providers.gemini_provider import GeminiProvider
from app.providers.openai_provider import OpenAICompatibleProvider
from app.providers.models import normalize_thinking
from app.providers.catalog import find_model_spec, get_available_models, ModelSpec

class LLMProviderRegistry:
    @staticmethod
    def get_provider(model_id: Optional[str] = None, thinking: Optional[str] = None) -> BaseLLMProvider:
        provider = LLMProviderRegistry._build(model_id)
        spec = find_model_spec(provider.model_id)
        provider.supports_thinking = bool(spec and spec.supports_thinking)
        provider.thinking = normalize_thinking(thinking)
        return provider

    @staticmethod
    def _build(model_id: Optional[str] = None) -> BaseLLMProvider:
        """
        Resolves model_id into the corresponding BaseLLMProvider instance.
        If model_id is None or unknown, falls back to the default available model.
        """
        available = get_available_models()
        default_spec = next((m for m in available if m.is_default), available[0])

        spec: Optional[ModelSpec] = None
        if model_id:
            spec = find_model_spec(model_id)

        if not spec:
            spec = default_spec

        if spec.provider == "gemini":
            return GeminiProvider(
                model_id=spec.id,
                model_name=spec.model_name,
                api_key=settings.GEMINI_API_KEY
            )
        elif spec.provider == "nvidia":
            return OpenAICompatibleProvider(
                model_id=spec.id,
                model_name=spec.model_name,
                api_key=settings.NVIDIA_API_KEY,
                base_url=settings.NVIDIA_BASE_URL
            )
        elif spec.provider == "openai":
            return OpenAICompatibleProvider(
                model_id=spec.id,
                model_name=spec.model_name,
                api_key=settings.OPENAI_API_KEY,
                base_url=settings.OPENAI_BASE_URL
            )
        elif spec.provider == "groq":
            return OpenAICompatibleProvider(
                model_id=spec.id,
                model_name=spec.model_name,
                api_key=settings.GROQ_API_KEY,
                base_url=settings.GROQ_BASE_URL
            )
        elif spec.provider == "aicredits":
            return OpenAICompatibleProvider(
                model_id=spec.id,
                model_name=spec.model_name,
                api_key=settings.AICREDITS_API_KEY,
                base_url=settings.AICREDITS_BASE_URL,
                enable_prompt_cache=spec.model_name.startswith("anthropic/claude-"),
            )
        else:
            # Fallback to default Gemini
            return GeminiProvider(
                model_id=default_spec.id,
                model_name=default_spec.model_name,
                api_key=settings.GEMINI_API_KEY
            )
