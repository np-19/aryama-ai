"""Task 6: rendering guide in every system prompt, and history compaction."""
import json
import re
from unittest.mock import patch

import pytest

from app.orchestrator.agent import AgentOrchestrator, build_system_instruction
from app.presentation.compact import compact_blocks, compact_history, summarise_block
from app.presentation.guide import MODEL_BLOCK_KINDS, RENDER_GUIDE

MODES = ("guest", "temporary", "normal")


def _estimate_tokens(text: str) -> int:
    # Same rough chars/4 estimate the agent uses when a provider reports no usage.
    return len(text) // 4


# --- guide ---------------------------------------------------------------


def test_guide_size_logged(capsys):
    tokens = _estimate_tokens(RENDER_GUIDE)
    with capsys.disabled():
        print(f"\n[render guide] {len(RENDER_GUIDE)} chars, ~{tokens} tokens (chars/4)")
    assert tokens <= 1200


def test_guide_has_one_closed_example_per_block():
    opened = re.findall(r"^```(\w+)", RENDER_GUIDE, re.M)
    assert sorted(opened) == sorted(MODEL_BLOCK_KINDS)
    # Every example is closed: openers and bare closers pair up.
    assert len(re.findall(r"^```\s*$", RENDER_GUIDE, re.M)) == len(opened)
    # Compacting the guide's own text turns every example into a summary line.
    compacted = compact_blocks(RENDER_GUIDE)
    assert not re.search(r"^```", compacted, re.M)
    for kind in MODEL_BLOCK_KINDS:
        assert f"[{kind}: " in compacted


def test_guide_states_the_rules():
    for phrase in ("plain", "Never invent data", "Don't repeat", "One question per choices block", "instead of listing"):
        assert phrase in RENDER_GUIDE


@pytest.mark.parametrize("mode", MODES)
def test_guide_in_every_prompt_variant(mode):
    prompt = build_system_instruction(mode, "\n<TemporalContext>t</TemporalContext>\n", "<S/>", "<M/>")
    assert prompt.startswith("You are Aryama,")
    assert "Bench" not in prompt
    assert RENDER_GUIDE in prompt
    # The guide comes before the per-turn context, so the cacheable prefix is stable.
    assert prompt.index(RENDER_GUIDE) < prompt.index("<TemporalContext>")


@pytest.mark.parametrize("mode", MODES)
def test_prompt_prefix_identical_across_turns(mode):
    a = build_system_instruction(mode, "\n<TemporalContext>10:00:01</TemporalContext>\n")
    b = build_system_instruction(mode, "\n<TemporalContext>10:05:42</TemporalContext>\n")
    cut = a.index(RENDER_GUIDE) + len(RENDER_GUIDE)
    assert a[:cut] == b[:cut]


# --- compaction ----------------------------------------------------------

CHART = """Here is the latency.

```chart line
title: p95 latency by concurrent users
unit: ms
users, keyword, vector
25, 18, 34
50, 20, 41
100, 26, 63
200, 41, 118
400, 71, 236
800, 130, 480
```

Vector search grows faster."""


def test_compact_chart():
    assert compact_blocks(CHART) == (
        "Here is the latency.\n\n[chart: p95 latency by concurrent users, 6 rows]\n\nVector search grows faster."
    )


@pytest.mark.parametrize(
    "kind,lines,expected",
    [
        ("compare", ["title: DBs", "pick: Postgres", "criteria: A, B", "Postgres | x | y", "SQLite | x | y", "note: n"],
         "[compare: DBs, 2 rows]"),
        ("compare", ["| Name | A |", "|---|---|", "| Postgres | x |"], "[compare: 2 rows]"),
        ("stats", ["title: run", "p95: 118 ms | vector", "Errors: 0"], "[stats: run, 2 items]"),
        ("timeline", ["title: Plan", "Mon | a | done", "Tue | b |"], "[timeline: Plan, 2 items]"),
        ("choices", ["question: Which one?", "- A | x", "- B", "- C"], "[choices: Which one?, 3 options]"),
        ("form", ["title: Settings", "Description: textarea", "Name: text, required", "submit: Go"],
         "[form: Settings, 2 fields]"),
        ("chart", ['{"type":"bar","title":"Rev","data":[{"q":"Q1","r":1},{"q":"Q2","r":2}]}'], "[chart: Rev, 2 rows]"),
        ("choices", ['{"question":"Pick","options":["A"]}'], "[choices: Pick, 1 option]"),
        ("chart", ["a, b", "x, 1"], "[chart: 1 row]"),
        ("stats", [], "[stats: 0 items]"),
    ],
)
def test_summarise_block(kind, lines, expected):
    assert summarise_block(kind, lines) == expected


def test_compact_keeps_code_and_unclosed_fences():
    code = "```python\nprint(1)\n```"
    assert compact_blocks(code) == code
    # A block fence inside a code fence is example text, not a block.
    nested = "````markdown\n```chart\na, b\nx, 1\n```\n````"
    assert compact_blocks(nested) == nested
    unclosed = "Text\n```chart\na, b\nx, 1"
    assert compact_blocks(unclosed) == unclosed
    assert compact_blocks("no fences") == "no fences"


def test_compact_tilde_fence_and_indent():
    text = "  ~~~~stats\ntitle: T\nA: 1\n~~~~\nafter"
    assert compact_blocks(text) == "[stats: T, 1 item]\nafter"


def test_compact_windows_line_endings():
    text = "```stats\r\ntitle: T\r\nA: 1\r\n```\r\nafter"
    assert compact_blocks(text).startswith("[stats: T, 1 item]")


def test_compact_history_keeps_last_two_assistant_turns():
    block = "```stats\ntitle: T\nA: 1\n```"
    history = [
        {"role": "user", "content": block},  # user text is never touched
        {"role": "model", "content": "one\n" + block},
        {"role": "user", "content": "q2"},
        {"role": "model", "content": "two\n" + block},
        {"role": "user", "content": "q3"},
        {"role": "model", "content": "three\n" + block},
        {"role": "user", "content": "q4"},
        {"role": "model", "content": "four\n" + block},
    ]
    original = json.dumps(history)
    out = compact_history(history)
    assert json.dumps(history) == original  # input not mutated
    assert out[0]["content"] == block
    assert out[1]["content"] == "one\n[stats: T, 1 item]"
    assert out[3]["content"] == "two\n[stats: T, 1 item]"
    assert out[5]["content"] == "three\n" + block
    assert out[7]["content"] == "four\n" + block
    assert compact_history(history[:4]) == history[:4]


# --- integration: run_stream sends the guide and the compacted history ---


@pytest.mark.asyncio
async def test_run_stream_uses_guide_and_compacted_history():
    from app.providers.base import BaseLLMProvider
    from app.providers.models import LLMChunk, LLMChunkType

    seen = {}

    class CaptureProvider(BaseLLMProvider):
        def __init__(self):
            super().__init__(model_id="gemini-3.5-flash-lite", model_name="gemini-3.5-flash-lite")

        async def stream_chat(self, messages, system_instruction, tools=None, temperature=0.2):
            seen["system"] = system_instruction
            seen["messages"] = [m.content for m in messages]
            yield LLMChunk(type=LLMChunkType.TOKEN, text="ok")
            yield LLMChunk(type=LLMChunkType.DONE)

    block = "```chart bar\ntitle: Rev\nq, r\nQ1, 1\nQ2, 2\n```"
    history = [
        {"role": "user", "content": "q1"},
        {"role": "model", "content": block},
        {"role": "user", "content": "q2"},
        {"role": "model", "content": block},
        {"role": "user", "content": "q3"},
        {"role": "model", "content": block},
    ]
    with patch("app.orchestrator.agent.LLMProviderRegistry.get_provider", return_value=CaptureProvider()), \
         patch("app.db.mongo.append_guest_turn", return_value=None):
        orch = AgentOrchestrator(db=None, session_id="guest-guide-test", user_id=None, model_id="gemini-3.5-flash-lite")
        async for _ in orch.run_stream("q4", chat_history=history):
            pass

    assert RENDER_GUIDE in seen["system"]
    assert seen["system"].startswith("You are Aryama,")
    assert seen["messages"] == ["q1", "[chart: Rev, 2 rows]", "q2", block, "q3", block, "q4"]
