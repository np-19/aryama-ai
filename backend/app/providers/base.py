from abc import ABC, abstractmethod
from typing import AsyncGenerator, List, Optional
from app.providers.models import LLMMessage, LLMToolDeclaration, LLMChunk

class BaseLLMProvider(ABC):
    def __init__(
        self,
        model_id: str,
        model_name: str,
        api_key: Optional[str] = None,
        base_url: Optional[str] = None
    ):
        self.model_id = model_id
        self.model_name = model_name
        self.api_key = api_key
        self.base_url = base_url
        # Set by the registry from the model spec and the user's choice.
        self.supports_thinking = False
        self.thinking = "balanced"

    @abstractmethod
    async def stream_chat(
        self,
        messages: List[LLMMessage],
        system_instruction: str,
        tools: Optional[List[LLMToolDeclaration]] = None,
        temperature: float = 0.2
    ) -> AsyncGenerator[LLMChunk, None]:
        """
        Streams response tokens and tool call requests in real time.
        Yields LLMChunk objects with type TOKEN, TOOL_CALL, ERROR, or DONE.
        """
        pass
