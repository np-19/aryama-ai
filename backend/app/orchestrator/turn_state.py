"""Request-local state shared by preparation, generation and cancellation."""
from dataclasses import dataclass, field
import time
from enum import Enum, auto
from typing import Any, Literal, Required, TypedDict

from app.providers import LLMMessage


class StreamEvent(TypedDict, total=False):
    type: Required[Literal[
        "init", "memory_context", "tool_start", "tool_end", "token", "reasoning",
        "ui_stream", "usage", "error", "done", "replace_text", "artifact",
        "memory_updated", "space_progress_updated",
    ]]
    model: str
    memories: list
    text: str
    tool: str
    args: dict
    engine: str | None
    result: Any
    duration_ms: float
    error: bool | str | None
    usage: dict
    message_id: str
    stop_reason: str | None
    code: str
    message: str
    request_id: str
    retryable: bool
    title: str
    artifact_type: str
    url: str
    id: str
    tier: str
    space_id: str


class Phase(Enum):
    ACTIVE = auto()
    SAVED = auto()
    DISCARDED = auto()
    FAILED = auto()
    SUPERSEDED = auto()


@dataclass
class Usage:
    input_tokens: int = 0
    output_tokens: int = 0
    cached_tokens: int = 0
    total_tokens: int = 0
    llm_calls: int = 0
    estimated: bool = False
    context_tokens: int | None = None
    context_estimated: bool = False
    context_window: int = 0

    def snapshot(self) -> dict:
        return vars(self).copy()


@dataclass
class TurnState:
    started: float = field(default_factory=time.perf_counter)
    phase: Phase = Phase.ACTIVE
    text: list[str] = field(default_factory=list)
    tools: list[dict] = field(default_factory=list)
    images: list[str] = field(default_factory=list)
    mem_ctx: dict = field(default_factory=dict)
    img_atts: list[dict] = field(default_factory=list)
    reasoning: list[str] = field(default_factory=list)
    reasoning_started: float | None = None
    reasoning_ended: float | None = None
    usage: Usage = field(default_factory=Usage)
    memory_prompt: str = ""
    passages: str = ""
    messages: list[LLMMessage] = field(default_factory=list)
    tool_index: dict = field(default_factory=dict)
    system_instruction: str = ""
    lookup_query: str | None = None
    supports_tools: bool = True
