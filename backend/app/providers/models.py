from enum import Enum
from typing import Optional, List, Dict, Any, Union
from pydantic import BaseModel, Field

class Role(str, Enum):
    SYSTEM = "system"
    USER = "user"
    ASSISTANT = "assistant"
    TOOL = "tool"

class LLMMessage(BaseModel):
    role: Role
    content: str
    name: Optional[str] = None
    tool_call_id: Optional[str] = None
    image_bytes: Optional[bytes] = None
    image_mime: Optional[str] = None
    attachments: List[Dict[str, Any]] = Field(default_factory=list)  # [{"bytes": bytes, "mime_type": str}]

class LLMToolDeclaration(BaseModel):
    name: str
    description: str
    parameters: Dict[str, Any]

    def to_openai_schema(self) -> Dict[str, Any]:
        """Translates parameters to standard JSON schema (lowercase types)."""
        props = {}
        for p_name, p_val in self.parameters.get("properties", {}).items():
            props[p_name] = {
                "type": p_val.get("type", "string").lower(),
                "description": p_val.get("description", "")
            }
        return {
            "type": "function",
            "function": {
                "name": self.name,
                "description": self.description,
                "parameters": {
                    "type": "object",
                    "properties": props,
                    "required": self.parameters.get("required", [])
                }
            }
        }

    def to_gemini_schema(self) -> Dict[str, Any]:
        """Translates parameters to Gemini schema (uppercase types)."""
        props = {}
        for p_name, p_val in self.parameters.get("properties", {}).items():
            props[p_name] = {
                "type": p_val.get("type", "STRING").upper(),
                "description": p_val.get("description", "")
            }
        return {
            "name": self.name,
            "description": self.description,
            "parameters": {
                "type": "OBJECT",
                "properties": props,
                "required": self.parameters.get("required", [])
            }
        }

class LLMChunkType(str, Enum):
    TOKEN = "token"
    TOOL_CALL = "tool_call"
    USAGE = "usage"
    ERROR = "error"
    DONE = "done"

class LLMChunk(BaseModel):
    type: LLMChunkType
    text: Optional[str] = None
    tool_call: Optional[Dict[str, Any]] = None  # {"name": str, "args": dict, "id": str}
    usage: Optional[Dict[str, Any]] = None      # {"input_tokens": int, "output_tokens": int, ...}
    error: Optional[str] = None
    duration_ms: Optional[float] = None
