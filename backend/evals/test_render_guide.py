"""Task 6: rendering guide in every system prompt, and history compaction."""
import json
import re
from unittest.mock import patch

import pytest

from app.orchestrator.agent import AgentOrchestrator, build_system_instruction, build_turn_context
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
    assert tokens <= 2100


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


ALL_MODES = MODES + ("temporary_personalized",)


@pytest.mark.parametrize("mode", ALL_MODES)
def test_guide_in_every_prompt_variant(mode):
    prompt = build_system_instruction(mode, "<SpaceContext/>")
    assert prompt.startswith("You are Aryama,")
    assert "Bench" not in prompt
    assert RENDER_GUIDE in prompt
    # Every mode shares the skeleton, including the safety and trust rules.
    for section in ("HOW TO ANSWER", "TOOLS", "TRUST", "Refuse to write malware"):
        assert section in prompt
    # The Space block (fixed for the chat) follows the guide; guests have none.
    assert ("<SpaceContext/>" in prompt) == (mode != "guest")
    # Time and memories never enter the system prompt.
    # (The MEMORY section names the tags; the blocks themselves start with a newline.)
    assert "<TemporalContext>\n" not in prompt and "<CoreProfile>\n" not in prompt


def test_turn_context_carries_time_memory_and_passages():
    ctx = build_turn_context("<T/>", "<CoreProfile>x</CoreProfile>", "<P/>")
    assert ctx == "<T/><CoreProfile>x</CoreProfile><P/>"


def test_temporary_chat_gets_tool_guidance():
    # Plain temporary chats have web search and Python too, so they get the tool lines.
    assert "search_web" in build_system_instruction("temporary")
    assert "search_web" not in build_system_instruction("guest")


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
        ("mermaid", ["title: Flow", "flowchart LR", "  A --> B"], "[mermaid: Flow, 2 lines]"),
        ("diagram", ["title: Flow", "node | a | Start", "node | b | End", "edge | a | b"], "[diagram: Flow, 2 nodes]"),
        ("svg", ['<svg viewBox="0 0 1 1"><title>Dot</title>', "<circle r='1'/></svg>"], "[svg: Dot, 2 lines]"),
        ("app", ["title: Calc", "<input id=a>", "<script>a.oninput=()=>{}</script>"], "[app: Calc, 2 lines]"),
        ("app", ["<title>Game</title>", "<canvas></canvas>"], "[app: Game, 2 lines]"),
        ("ui", ["label: Plan", "title: Kyoto", "grid 2", "  metric A | 1", "  metric B | 2"], "[ui: Kyoto, 3 elements]"),
        ("diff", ["title: Fix", "--- a/x.js", "+++ b/x.js", "@@ -1 +1 @@", "-a", "+b", " c"], "[diff: Fix, 2 changed lines]"),
        ("diff", ["--- a/x.js", "+++ b/x.js", "+b"], "[diff: x.js, 1 changed line]"),
        ("files", ["title: API", "== package.json", "{}", "== src/index.js", "x"], "[files: API, 2 files]"),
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
    assert seen["messages"][:-1] == ["q1", "[chart: Rev, 2 rows]", "q2", block, "q3", block]
    # This turn's time rides on the newest message, not the system prompt.
    assert seen["messages"][-1].endswith("\n\nq4")
    assert "<TemporalContext>" in seen["messages"][-1]
    assert "<TemporalContext>" not in seen["system"]


# --- history budget: oldest messages are dropped, turns stay whole ---


def test_fit_history_keeps_everything_under_budget():
    from app.presentation.compact import fit_history

    history = [{"role": "user", "content": "a" * 40}, {"role": "model", "content": "b" * 40}]
    assert fit_history(history, 100) == (history, 0)


def test_fit_history_drops_oldest_and_starts_on_a_user_message():
    from app.presentation.compact import fit_history

    history = [
        {"role": "user", "content": "u" * 400},   # 100 tokens
        {"role": "model", "content": "m" * 400},  # 100
        {"role": "user", "content": "u" * 40},    # 10
        {"role": "model", "content": "m" * 40},   # 10
    ]
    # Dropping only the first message would leave a model reply first; it goes too.
    kept, dropped = fit_history(history, 150)
    assert dropped == 2
    assert kept == history[2:]
    assert fit_history(history, 0) == ([], 4)


def test_fit_history_counts_images():
    from app.presentation.compact import IMAGE_TOKENS, estimate_tokens

    msg = {"role": "user", "content": "hi", "meta": {"attachments": [{"is_image": True}, {"is_image": False}]}}
    assert estimate_tokens(msg) == IMAGE_TOKENS


@pytest.mark.asyncio
async def test_run_stream_drops_old_history_when_over_budget():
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

    big = "x" * 4_000_000  # ~1M tokens, more than 60% of Flash Lite's 1M-token window
    history = [
        {"role": "user", "content": big},
        {"role": "model", "content": "old reply"},
        {"role": "user", "content": "recent"},
        {"role": "model", "content": "recent reply"},
    ]
    with patch("app.orchestrator.agent.LLMProviderRegistry.get_provider", return_value=CaptureProvider()), \
         patch("app.db.mongo.append_guest_turn", return_value=None):
        orch = AgentOrchestrator(db=None, session_id="guest-budget-test", user_id=None, model_id="gemini-3.5-flash-lite")
        async for _ in orch.run_stream("now", chat_history=history):
            pass

    assert seen["messages"][:2] == ["recent", "recent reply"]
    assert seen["messages"][2].endswith("now")
    assert "The 2 oldest messages of this chat are left out" in seen["system"]
    assert "search_past_conversations" not in seen["system"]  # guest: no such tool


# --- tool schemas: enums and Optional types survive, empty descriptions are left out ---


def test_tool_schemas_carry_enums_and_types():
    from app.orchestrator.registry import tool_registry
    from app.providers.models import LLMToolDeclaration

    decls = {d["name"]: d for d in tool_registry.list_gemini_declarations()}
    clock = LLMToolDeclaration(**decls["clock"])
    props = clock.to_openai_schema()["function"]["parameters"]["properties"]
    assert props["operation"]["enum"] == ["now", "convert", "offset", "diff"]
    assert props["days_offset"]["type"] == "integer"
    assert clock.to_gemini_schema()["parameters"]["properties"]["operation"]["type"] == "STRING"

    remember = LLMToolDeclaration(**decls["remember_fact"]).to_openai_schema()["function"]["parameters"]
    assert remember["properties"]["scope"]["enum"] == ["global", "space"]
    assert "description" not in remember["properties"]["category"]
    assert remember["required"] == ["fact"]


def test_personalized_temporary_prompt_reads_memory_but_forbids_saving():
    from app.orchestrator.agent import build_system_instruction

    prompt = build_system_instruction("temporary_personalized")
    assert "saved memories on the latest message" in prompt
    assert "cannot save or forget memories" in prompt
    plain = build_system_instruction("temporary")
    assert "no memories or earlier chats are available" in plain


@pytest.mark.asyncio
async def test_memory_saved_mid_chat_keeps_the_system_prompt_cacheable():
    """A memory saved between turns shows up on the newest message only: the
    system prompt (and so the cached prefix with all history) is unchanged."""
    import uuid
    from unittest.mock import AsyncMock
    from app.providers.base import BaseLLMProvider
    from app.providers.models import LLMChunk, LLMChunkType

    calls = []

    class CaptureProvider(BaseLLMProvider):
        def __init__(self):
            super().__init__(model_id="gemini-3.5-flash-lite", model_name="gemini-3.5-flash-lite")

        async def stream_chat(self, messages, system_instruction, tools=None, temperature=0.2):
            calls.append({"system": system_instruction, "messages": [m.content for m in messages]})
            yield LLMChunk(type=LLMChunkType.TOKEN, text="ok")
            yield LLMChunk(type=LLMChunkType.DONE)

    scope = {"space_name": None, "space_instruction": "", "space_files": [], "session_files": [],
             "always_search_kb": True, "strict_kb_only": False}
    memories = [["- Uses Fedora"], ["- Uses Fedora", "- Prefers Go"]]
    history = [{"role": "user", "content": "q1"}, {"role": "model", "content": "a1"}]
    agent = "app.orchestrator.agent.AgentOrchestrator"
    for lines in memories:
        mem = {"memory_enabled": True, "core_profile": "\n".join(lines), "space_profile": "",
               "recent_digest": "", "references": []}
        with patch("app.orchestrator.agent.LLMProviderRegistry.get_provider", return_value=CaptureProvider()), \
             patch(f"{agent}._build_memory_context", AsyncMock(return_value=mem)), \
             patch(f"{agent}._fetch_space_and_session_context", AsyncMock(return_value=dict(scope))), \
             patch(f"{agent}._load_context_summary", AsyncMock(return_value=("", None))), \
             patch(f"{agent}._persist_turn", AsyncMock(return_value=None)), \
             patch("app.orchestrator.agent.AuditLogger.log_call", AsyncMock(return_value=None)):
            orch = AgentOrchestrator(db=None, session_id=str(uuid.uuid4()), user_id=str(uuid.uuid4()),
                                     model_id="gemini-3.5-flash-lite")
            async for _ in orch.run_stream("q2", chat_history=list(history)):
                pass

    first, second = calls
    assert first["system"] == second["system"]
    assert "<CoreProfile>\n" not in first["system"] and "Uses Fedora" not in first["system"]
    assert first["messages"][:-1] == second["messages"][:-1] == ["q1", "a1"]
    assert "Prefers Go" not in first["messages"][-1]
    assert "Prefers Go" in second["messages"][-1] and second["messages"][-1].endswith("q2")
