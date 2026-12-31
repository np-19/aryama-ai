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
    tool_calls: List[Dict[str, Any]] = Field(default_factory=list)
    image_bytes: Optional[bytes] = None
    image_mime: Optional[str] = None
    attachments: List[Dict[str, Any]] = Field(default_factory=list)  # [{"bytes": bytes, "mime_type": str}]

def normalize_json_schema(schema: Dict[str, Any]) -> Dict[str, Any]:
    out: Dict[str, Any] = dict(schema)
    if isinstance(out.get("type"), str):
        out["type"] = out["type"].lower()
    if isinstance(out.get("properties"), dict):
        out["properties"] = {
            k: normalize_json_schema(v) if isinstance(v, dict) else v
            for k, v in out["properties"].items()
        }
    if isinstance(out.get("items"), dict):
        out["items"] = normalize_json_schema(out["items"])
    return out


class LLMToolDeclaration(BaseModel):
    name: str
    description: str
    parameters: Dict[str, Any]

    def _props(self, upper: bool) -> Dict[str, Any]:
        """Each parameter's type, plus description and enum when set (empty ones cost tokens)."""
        props = {}
        for p_name, p_val in self.parameters.get("properties", {}).items():
            p_type = str(p_val.get("type", "string"))
            prop: Dict[str, Any] = {"type": p_type.upper() if upper else p_type.lower()}
            if p_type.upper() == "ARRAY":
                prop["items"] = {"type": "STRING" if upper else "string"}
            if p_val.get("description"):
                prop["description"] = p_val["description"]
            if p_val.get("enum"):
                prop["enum"] = list(p_val["enum"])
            props[p_name] = prop
        return props

    def to_openai_schema(self) -> Dict[str, Any]:
        """Translates parameters to standard JSON schema (lowercase types)."""
        props = self._props(upper=False)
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
        props = self._props(upper=True)
        return {
            "name": self.name,
            "description": self.description,
            "parameters": {
                "type": "OBJECT",
                "properties": props,
                "required": self.parameters.get("required", [])
            }
        }

# How hard a reasoning model thinks before answering. fast: little or none;
# balanced: the model's default (Nemotron gets a thinking budget so it always answers);
# deep: as much as it likes.
THINKING_MODES = ("fast", "balanced", "deep")
DEFAULT_THINKING = "balanced"


def normalize_thinking(mode: Optional[str]) -> str:
    mode = (mode or "").strip().lower()
    return mode if mode in THINKING_MODES else DEFAULT_THINKING


class LLMChunkType(str, Enum):
    TOKEN = "token"
    REASONING = "reasoning"  # the model thinking before it answers; shown live, not saved
    TOOL_START = "tool_start"  # early hint when a tool call begins streaming its arguments
    TOOL_DELTA = "tool_delta"  # incremental arguments chunk for live streamable visuals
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
    error_code: Optional[str] = None
    retryable: Optional[bool] = None
    duration_ms: Optional[float] = None
    finish_reason: Optional[str] = None  # on DONE: "length" when the output cap cut the reply
