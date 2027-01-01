"""Unit tests for the 3-tier Generative UI tools and small-model guardrails."""

import pytest
from app.tools.ui_tool import (
    extract_streamable_svg,
    get_ui_spec,
    render_inline_ui,
    manage_artifact,
    ui_tool_result_for_model,
)


@pytest.mark.asyncio
async def test_get_ui_spec_returns_all_tiers():
    for tier in ("openui", "svg", "html"):
        res = await get_ui_spec(tier=tier, session_id="s-spec")
        assert res["ok"] is True
        assert res["tier"] == tier
        assert len(res["spec"]) > 100


@pytest.mark.asyncio
async def test_render_inline_openui_strips_fences_and_validates():
    sid = "s-openui-1"
    await get_ui_spec(tier="openui", session_id=sid)
    code = """```openui
root = Panel("Pricing", [m, s])
$seats = 5
m = Metric("Total", @Currency($seats * 20, "$"))
s = Slider("Seats", 1, 50, 1, $seats, "seats")
```"""
    res = await render_inline_ui(tier="openui", title="Pricing", code=code, session_id=sid)
    assert res["ok"] is True
    assert res["ui_block"]["tier"] == "openui"
    assert not res["ui_block"]["code"].startswith("```")
    compact = ui_tool_result_for_model("render_inline_ui", res)
    assert compact["rendered"] is True
    assert "code" not in compact


@pytest.mark.asyncio
async def test_small_model_cold_failure_receives_spec_and_retry_cap():
    sid = "s-retry-cap"
    r1 = await render_inline_ui(
        tier="openui",
        title="Bad",
        code='root = Panel("X", [UnknownWidget("hi")])',
        session_id=sid,
    )
    assert r1["ok"] is False
    assert "Unknown component" in r1["error"]
    assert "spec" in r1  # Spec auto-attached on first cold failure

    r2 = await render_inline_ui(
        tier="openui",
        title="Bad2",
        code='root = Panel("X", [UnknownWidget("hi")])',
        session_id=sid,
    )
    assert r2["ok"] is False
    assert "fallback" not in r2

    r3 = await render_inline_ui(
        tier="openui",
        title="Bad3",
        code='root = Panel("X", [UnknownWidget("hi")])',
        session_id=sid,
    )
    assert r3["ok"] is False
    assert "fallback" in r3  # Hard cap prevents infinite retry loops


@pytest.mark.asyncio
async def test_render_inline_svg_synthesizes_viewbox_and_blocks_scripts():
    sid = "s-svg-1"
    await get_ui_spec(tier="svg", session_id=sid)

    ok_res = await render_inline_ui(
        tier="svg",
        title="Box",
        code='<svg xmlns="http://www.w3.org/2000/svg" width="400" height="200"><rect x="10" y="10" width="100" height="50"/></svg>',
        session_id=sid,
    )
    assert ok_res["ok"] is True
    assert 'viewBox="0 0 400 200"' in ok_res["ui_block"]["code"]

    bad_res = await render_inline_ui(
        tier="svg",
        title="XSS",
        code='<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><script>alert(1)</script></svg>',
        session_id=sid,
    )
    assert bad_res["ok"] is False
    assert "script" in bad_res["error"].lower()


@pytest.mark.asyncio
async def test_manage_artifact_create_patch_and_replace_lifecycle():
    sid = "s-art-1"
    await get_ui_spec(tier="html", session_id=sid)

    created = await manage_artifact(
        action="create",
        title="Counter App",
        tier="html",
        content="<div class='card'><h1>Count: 0</h1></div>",
        session_id=sid,
    )
    assert created["ok"] is True
    aid = created["artifact"]["id"]
    assert created["artifact"]["version"] == 1

    patched = await manage_artifact(
        action="patch",
        title="Counter App",
        tier="html",
        artifact_id=aid,
        find_text="Count: 0",
        replace_text="Count: 10",
        session_id=sid,
    )
    assert patched["ok"] is True
    assert patched["artifact"]["version"] == 2
    assert "Count: 10" in patched["artifact"]["content"]

    missed = await manage_artifact(
        action="patch",
        title="Counter App",
        tier="html",
        artifact_id=aid,
        find_text="NON_EXISTENT_TEXT",
        replace_text="x",
        session_id=sid,
    )
    assert missed["ok"] is False
    assert "current_excerpt" in missed

    replaced = await manage_artifact(
        action="replace",
        title="Counter App",
        tier="html",
        artifact_id=aid,
        content="<div class='card'><h1>Reset</h1></div>",
        session_id=sid,
    )
    assert replaced["ok"] is True
    assert replaced["artifact"]["version"] == 3

    blocked_cdn = await manage_artifact(
        action="create",
        title="CDN App",
        tier="html",
        content='<script src="https://evil.example/x.js"></script>',
        session_id=sid,
    )
    assert blocked_cdn["ok"] is False
    assert "CSP" in blocked_cdn["error"]


def test_extract_streamable_svg_gates_on_safety_and_xml_checks():
    # Unclosed <defs> should wait rather than emitting broken XML
    unclosed_defs = '{"tier":"svg","title":"Arch","code":"<svg xmlns=\\"http://www.w3.org/2000/svg\\" viewBox=\\"0 0 680 200\\"><defs><marker id=\\"a\\"'
    assert extract_streamable_svg(unclosed_defs) is None

    # Unsafe <script> must never stream
    unsafe = '{"tier":"svg","title":"XSS","code":"<svg xmlns=\\"http://www.w3.org/2000/svg\\" viewBox=\\"0 0 680 200\\"><script>alert(1)</script><rect x=\\"0\\" y=\\"0\\" width=\\"10\\" height=\\"10\\"/>'
    assert extract_streamable_svg(unsafe) is None

    # Valid partial SVG trimmed mid-tag closes cleanly and passes checks
    partial_ok = '{"tier":"svg","title":"Hybrid Flow","code":"<svg xmlns=\\"http://www.w3.org/2000/svg\\" viewBox=\\"0 0 680 200\\"><g><rect x=\\"10\\" y=\\"10\\" width=\\"100\\" height=\\"40\\"/><rect x=\\"150'
    frame = extract_streamable_svg(partial_ok)
    assert frame is not None
    assert frame["title"] == "Hybrid Flow"
    assert frame["code"].endswith("</svg>")
    assert "</g>" in frame["code"]

    # Non-SVG tiers are ignored
    assert extract_streamable_svg('{"tier":"openui","title":"X","code":"root = Panel(\\"X\\", [])"}') is None


@pytest.mark.asyncio
async def test_widget_spec_validation_and_inline_artifact_display():
    sid = "test-widget-inline"
    spec = await get_ui_spec(tier="widget", session_id=sid)
    assert spec["ok"] is True
    assert "ui.svg" in spec["spec"]

    ok_widget = await render_inline_ui(
        tier="widget",
        title="Ohm Circuit",
        code='const state = { v: 12 }; function render(s, ui) { return ui.card("Ohm", [ui.metric("V", `${s.v}V`)]); }',
        session_id=sid,
    )
    assert ok_widget["ok"] is True
    assert ok_widget["ui_block"]["tier"] == "widget"

    blocked_fetch = await render_inline_ui(
        tier="widget",
        title="Bad Widget",
        code='function render(s, ui) { fetch("https://evil.test"); return ui.card("X", []); }',
        session_id=sid,
    )
    assert blocked_fetch["ok"] is False
    assert "fetch" in blocked_fetch["error"]

    inline_art = await manage_artifact(
        action="create",
        title="Projectile Lab",
        tier="html",
        display="inline",
        content="<canvas id='c'></canvas>",
        session_id=sid,
    )
    assert inline_art["ok"] is True
    assert inline_art["artifact"]["display"] == "inline"

    patched = await manage_artifact(
        action="patch",
        title="Projectile Lab",
        tier="html",
        artifact_id=inline_art["artifact"]["id"],
        find_text="id='c'",
        replace_text="id='sim'",
        session_id=sid,
    )
    assert patched["ok"] is True
    assert patched["artifact"]["display"] == "inline"


def test_visual_intent_hint_routes_svg_mermaid_widget_and_skips_plain_chat():
    from app.presentation.ui_specs import visual_intent_hint

    # Plain greetings & pure code debugging stay plain Markdown
    assert visual_intent_hint("hi there") == ""
    assert visual_intent_hint("fix this TypeError in my python script please") == ""

    # System design / how-it-works -> SVG or ArchitectureFlow (NOT Mermaid)
    svg_hint = visual_intent_hint("Explain the high-level system design of Amazon")
    assert "```svg" in svg_hint

    arch_flow_hint = visual_intent_hint("Explain the end-to-end architecture from upload to playback")
    assert "ArchitectureFlow" in arch_flow_hint

    how_hint = visual_intent_hint("How does Python memory management work?")
    assert "```svg" in how_hint
    assert "NOT Mermaid" in how_hint

    # Formal diagrams -> Mermaid
    mermaid_hint = visual_intent_hint("Show the order lifecycle state machine")
    assert "Mermaid" in mermaid_hint

    er_hint = visual_intent_hint("Design the database schema ER diagram for an e-commerce app")
    assert "Mermaid" in er_hint

    # Interactive models -> widget
    widget_hint = visual_intent_hint("Help me explore SIP compound interest and cost tradeoffs")
    assert "```widget" in widget_hint

    # Physics simulation -> inline HTML canvas
    sim_hint = visual_intent_hint("Build a projectile motion physics simulation")
    assert "display='inline'" in sim_hint

    # High-recall sensitivity: short prompts, comparisons, conceptual explanations, study plans, standalone apps
    assert "```svg" in visual_intent_hint("explain DNS")
    assert "```openui" in visual_intent_hint("REST vs gRPC")
    assert "```openui" in visual_intent_hint("Give me a 4-week DSA study plan")
    assert "```widget" in visual_intent_hint("Calculate my home loan EMI and amortization")
    assert "display='drawer'" in visual_intent_hint("Build a Pomodoro timer app")
    assert visual_intent_hint("thanks!") == ""
    assert visual_intent_hint("ok") == ""


def test_system_prompt_prioritizes_requested_format():
    from app.orchestrator.prompts import build_system_instruction

    prompt = build_system_instruction("normal")
    assert "Follow the user's requested format first" in prompt
    assert "If the user asks to present the answer as a table" in prompt
    assert "Keep the table outside code fences." in prompt
    assert "visual and interactive AI assistant" in prompt


@pytest.mark.parametrize(
    "message",
    [
        "give a table",
        "table",
        "Put the advantages and disadvantages in a table",
        "Compare circuit switching vs packet switching as a table",
        "Make a side-by-side table of costs and tradeoffs",
        "Give me a comparison table and a chart",
    ],
)
def test_visual_intent_hint_prioritizes_requested_table(message):
    from app.presentation.ui_specs import visual_intent_hint

    hint = visual_intent_hint(message)
    assert "Markdown table" in hint
    assert "header" in hint
    assert "rows" in hint


def test_visual_intent_hint_preserves_table_schema_diagram():
    from app.presentation.ui_specs import visual_intent_hint

    assert "Mermaid" in visual_intent_hint("Draw a diagram of the table schema")


def test_render_inline_ui_not_registered_in_tool_registry():
    from app.orchestrator.registry import tool_registry
    import app.tools.ui_tool  # noqa: F401

    assert tool_registry.get_tool("render_inline_ui") is None
    assert tool_registry.get_tool("get_ui_spec") is not None
    assert tool_registry.get_tool("manage_artifact") is not None

@pytest.mark.parametrize("message, expected", [
    ("Explain the upload pipeline", "ArchitectureFlow"),
    ("Draw a branching end-to-end pipeline", "```svg"),
    ("Draw the interactive pipeline as SVG", "```svg"),
    ("Let me tweak inputs to an interactive data pipeline", "```widget"),
])
def test_pipeline_routing(message, expected):
    from app.presentation.ui_specs import visual_intent_hint

    assert expected in visual_intent_hint(message)


@pytest.mark.parametrize("available", [True, False])
def test_artifact_guidance_matches_capabilities(available):
    from app.orchestrator.prompts import build_prompts

    system, context = build_prompts(
        mode="guest", space_block="", memory_block="", mem_ctx={}, in_space=False,
        client_timezone=None, user_prompt="Build a timer app",
        prefetched_passages_block="", lookup_query=None, artifacts_available=available,
    )
    for prompt in (system, context):
        assert ("manage_artifact" in prompt) == available
        assert ("get_ui_spec" in prompt) == available


def test_ui_session_store_lru_eviction_and_clear():
    from app.tools.ui_tool import _UISessionStore

    store = _UISessionStore(max_entries=2)
    store.mark_spec_read("s1", "openui")
    store.mark_spec_read("s2", "svg")
    store.mark_spec_read("s1", "html")  # s1 becomes most recently used; s2 is evicted next
    store.mark_spec_read("s3", "openui")

    assert store.has_read_spec("s1", "openui") is True
    assert store.has_read_spec("s2", "svg") is False
    assert store.has_read_spec("s3", "openui") is True

    assert store.bump_retry("s1", "openui") == 1
    assert store.bump_retry("s1", "openui") == 2
    store.reset_retry("s1", "openui")
    assert store.bump_retry("s1", "openui") == 1

    store.put_artifact("s1", "a1", {"id": "a1", "version": 1})
    store.put_artifact("s2", "a2", {"id": "a2", "version": 1})
    store.put_artifact("s3", "a3", {"id": "a3", "version": 1})
    assert store.get_artifact("s1", "a1") is None
    assert store.get_artifact("s3", "a3") == {"id": "a3", "version": 1}

    store.clear()
    assert store.has_read_spec("s3", "openui") is False
    assert store.get_artifact("s3", "a3") is None
