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
    SAVING = auto()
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

    def record_compaction(self, usage: dict) -> None:
        self.input_tokens += usage["input_tokens"]
        self.output_tokens += usage["output_tokens"]
        self.cached_tokens += usage["cached_tokens"]
        self.total_tokens += usage["total_tokens"]
        self.llm_calls += usage["calls"]
        self.estimated = self.estimated or usage["estimated"] or not usage["calls"]

    def record_round(self, reported_usage: dict) -> None:
        call_in = int(reported_usage.get("input_tokens") or 0)
        call_out = int(reported_usage.get("output_tokens") or 0)
        self.context_tokens = int(reported_usage.get("total_tokens") or (call_in + call_out))
        self.context_estimated = bool(reported_usage.get("estimated"))
        self.input_tokens += call_in
        self.output_tokens += call_out
        self.cached_tokens += int(reported_usage.get("cached_tokens") or 0)
        self.total_tokens += self.context_tokens
        self.llm_calls += 1
        self.estimated = self.estimated or self.context_estimated

    def snapshot(self) -> dict:
        return vars(self).copy()


@dataclass
class Reasoning:
    parts: list[str] = field(default_factory=list)
    started: float | None = None
    ended: float | None = None

    def append(self, text: str) -> None:
        if self.started is None:
            self.started = time.perf_counter()
        self.ended = None
        self.parts.append(text)

    def end(self) -> None:
        if self.started is not None and self.ended is None:
            self.ended = time.perf_counter()


@dataclass
class ModelContext:
    messages: list[LLMMessage] = field(default_factory=list)
    tool_index: dict = field(default_factory=dict)
    system_instruction: str = ""
    lookup_query: str | None = None
    supports_tools: bool = True
    vision: bool = False


@dataclass
class TurnState:
    started: float = field(default_factory=time.perf_counter)
    text: list[str] = field(default_factory=list)
    tools: list[dict] = field(default_factory=list)
    images: list[str] = field(default_factory=list)
    mem_ctx: dict = field(default_factory=dict)
    img_atts: list[dict] = field(default_factory=list)
    reasoning: Reasoning = field(default_factory=Reasoning)
    usage: Usage = field(default_factory=Usage)
    memory_prompt: str = ""
    model: ModelContext = field(default_factory=ModelContext)
