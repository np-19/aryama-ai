import pytest
from unittest.mock import patch
from app.providers import (
    LLMProviderRegistry,
    GeminiProvider,
    OpenAICompatibleProvider,
    LLMToolDeclaration,
    LLMMessage,
    Role,
    get_available_models,
    find_model_spec
)

def test_tool_declaration_schema_translation():
    tool = LLMToolDeclaration(
        name="calculator",
        description="Evaluates math expressions",
        parameters={
            "type": "OBJECT",
            "properties": {
                "expression": {"type": "STRING", "description": "Math expression"}
            },
            "required": ["expression"]
        }
    )

    # Gemini schema translation
    gemini_schema = tool.to_gemini_schema()
    assert gemini_schema["name"] == "calculator"
    assert gemini_schema["parameters"]["type"] == "OBJECT"
    assert gemini_schema["parameters"]["properties"]["expression"]["type"] == "STRING"

    # OpenAI schema translation
    openai_schema = tool.to_openai_schema()
    assert openai_schema["type"] == "function"
    assert openai_schema["function"]["name"] == "calculator"
    assert openai_schema["function"]["parameters"]["type"] == "object"
    assert openai_schema["function"]["parameters"]["properties"]["expression"]["type"] == "string"

def test_provider_registry_resolution():
    # Resolves Gemini provider
    gemini_p = LLMProviderRegistry.get_provider("gemini-3.5-flash-lite")
    assert isinstance(gemini_p, GeminiProvider)
    assert gemini_p.model_name == "gemini-3.5-flash-lite"

    # Resolves NVIDIA NIM provider with OpenAICompatibleProvider
    nim_p = LLMProviderRegistry.get_provider("nim-llama-3.3-70b")
    assert isinstance(nim_p, OpenAICompatibleProvider)
    assert nim_p.model_name == "meta/llama-3.3-70b-instruct"
    assert "nvidia.com" in nim_p.base_url

def test_model_capabilities():
    gemini_spec = find_model_spec("gemini-3.5-flash-lite")
    assert gemini_spec is not None
    assert gemini_spec.supports_vision is True
    assert gemini_spec.supports_tools is True

    llama_spec = find_model_spec("nim-llama-3.3-70b")
    assert llama_spec is not None
    assert llama_spec.supports_vision is False
    assert llama_spec.supports_tools is True

    nemotron_spec = find_model_spec("nvidia-nemotron-3.5-super-vl-120b")
    assert nemotron_spec is not None
    assert nemotron_spec.supports_vision is True
    assert nemotron_spec.supports_tools is True

def test_hybrid_env_model_activation():
    # 1. NVIDIA key is set, but NVIDIA_MODEL is not -> zero NVIDIA models appear!
    with patch("app.core.config.settings.NVIDIA_API_KEY", "test-nvidia-key"), \
         patch("app.core.config.settings.NVIDIA_MODEL", None):
        models = get_available_models()
        ids = [m.id for m in models]
        assert not any("nim-" in m_id for m_id in ids)

    # 2. Both NVIDIA key and NVIDIA_MODEL are set -> only the specified model appears!
    with patch("app.core.config.settings.NVIDIA_API_KEY", "test-nvidia-key"), \
         patch("app.core.config.settings.NVIDIA_MODEL", "meta/llama-3.3-70b-instruct"):
        models = get_available_models()
        ids = [m.id for m in models]
        assert "nim-llama-3.3-70b" in ids
        assert "nim-mistral-large-2" not in ids

    # 3. Comma-separated list in .env activates multiple explicit models
    with patch("app.core.config.settings.NVIDIA_API_KEY", "test-nvidia-key"), \
         patch("app.core.config.settings.NVIDIA_MODEL", "meta/llama-3.3-70b-instruct,nvidia/nemotron-3.5-super-vl-120b-a12b"):
        models = get_available_models()
        ids = [m.id for m in models]
        assert "nim-llama-3.3-70b" in ids
        assert "nvidia-nemotron-3.5-super-vl-120b" in ids
        assert "nim-mistral-large-2" not in ids

    # 4. Custom model slug not in catalog dynamically creates spec
    with patch("app.core.config.settings.NVIDIA_API_KEY", "test-nvidia-key"), \
         patch("app.core.config.settings.NVIDIA_MODEL", "qwen/qwen2.5-72b-instruct"):
        models = get_available_models()
        qwen = next((m for m in models if "qwen" in m.id), None)
        assert qwen is not None
        assert qwen.model_name == "qwen/qwen2.5-72b-instruct"
        assert qwen.provider == "nvidia"
        assert qwen.supports_tools is True


def test_build_gemini_contents_never_ends_with_model_turn():
    from app.providers.gemini_provider import build_gemini_contents

    # 1. Empty/whitespace trailing user turn after a model turn gets a non-empty fallback
    contents_empty_user = build_gemini_contents([
        LLMMessage(role=Role.USER, content="Hi"),
        LLMMessage(role=Role.ASSISTANT, content="Hello!"),
        LLMMessage(role=Role.USER, content="   "),
    ])
    assert contents_empty_user[-1].role == "user"
    assert contents_empty_user[-1].parts[0].text == "Continue."

    # 2. Messages ending with an assistant turn get a synthetic user turn appended
    contents_ending_model = build_gemini_contents([
        LLMMessage(role=Role.USER, content="Hi"),
        LLMMessage(role=Role.ASSISTANT, content="Hello!"),
    ])
    assert contents_ending_model[-1].role == "user"
    assert contents_ending_model[-1].parts[0].text == "Continue."

    # 3. Image-only user turn omits empty text part while remaining role="user"
    contents_image_only = build_gemini_contents([
        LLMMessage(role=Role.USER, content="", attachments=[{"bytes": b"png", "mime_type": "image/png"}]),
    ])
    assert contents_image_only[-1].role == "user"
    assert len(contents_image_only[-1].parts) == 1
    assert contents_image_only[-1].parts[0].inline_data is not None

    # 4. Tool response after assistant turn maps to role="user"
    contents_tool = build_gemini_contents([
        LLMMessage(role=Role.USER, content="What time is it?"),
        LLMMessage(role=Role.ASSISTANT, content=""),
        LLMMessage(role=Role.TOOL, name="clock", content='{"time": "12:00"}'),
    ])
    assert contents_tool[-1].role == "user"
    assert contents_tool[-1].parts[0].function_response.name == "clock"

def test_thinking_modes():
    from app.providers.models import normalize_thinking
    from app.providers.catalog import ModelSpec

    assert normalize_thinking("Deep") == "deep"
    assert normalize_thinking(None) == "balanced"
    assert normalize_thinking("max") == "balanced"

    # Gemini and Nemotron accept a thinking mode; other models don't.
    assert find_model_spec("gemini-3.5-flash-lite").supports_thinking is True
    assert find_model_spec("nvidia-nemotron-3.5-super-vl-120b").supports_thinking is True
    assert find_model_spec("gpt-4o").supports_thinking is False
    custom = ModelSpec(id="x", name="x", provider="nvidia", model_name="nvidia/nemotron-x",
                       description="", context_window=1, supports_vision=False, supports_tools=False)
    assert custom.supports_thinking is True

    p = LLMProviderRegistry.get_provider("nvidia-nemotron-3.5-super-vl-120b", thinking="fast")
    assert p.supports_thinking is True and p.thinking == "fast"
    p = LLMProviderRegistry.get_provider("gpt-4o", thinking="deep")
    assert p.supports_thinking is False
