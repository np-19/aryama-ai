"""On-demand Generative UI specs and routing prompt for the 3-tier UI system.

Tier 1 (`openui`): Predefined & reactive native UI blocks (charts, Mermaid, KPIs,
ArchitectureFlow, quizzes, flashcards, checklists, sliders, calculators, filterable views).
Tier 2 (`svg`): Theme-native conceptual & spatial diagrams.
Tier 3 (`html`): Bespoke interactive apps, simulations, prototypes, and documents
rendered in the split-pane Artifact workspace.
"""

import re
from typing import Dict

TIMELINE_GUIDANCE = (
    "For execution timelines, calculate stage start and end times once. Use one elapsed-time mapping for axis ticks, "
    "bar endpoints, and the completion marker. Draw concurrent stages on separate lanes at their actual start times "
    "so they overlap horizontally. Use the latest stage end for both the displayed total and the completion marker."
)
VISUAL_ICON_GUIDANCE = (
    "Use labeled shapes and connectors for diagrams, and plain text labels for controls. "
    "Skip decorative icons and emoji. Do not generate icons, logos, or pictograms. "
    "Keep standard diagram notation when it conveys meaning."
)
NATIVE_ICON_GUIDANCE = (
    "Optional host-rendered icons: database, server, storage, cloud, queue, warning, info, check, download, reset. "
    "Use an icon only when it helps identify a role, status, or action and directly matches that role. "
    "Omit it if none matches, such as a browser in an architecture diagram. Keep the visible label. "
    "Architecture diagrams can use host-rendered Iconify logos from the logos or devicon collections. "
    "Supply an ID only when you know it matches the technology, and omit it if uncertain."
)
ARCHITECTURE_FLOW_GUIDANCE = (
    "For connected systems, show each main flow from actor to destination, including the handoffs between phases "
    "and the final delivery to the receiving client. Plan the nodes and directed connections before drawing. "
    "Choose one reading direction, align related nodes, and leave open lanes between them for connectors. "
    "Anchor arrows at the source and target node borders. Route bends through whitespace so arrows do not cross "
    "labels, nodes, or section headings. Use short edge labels for important handoffs, solid arrows for media or data "
    "transfers, and dashed arrows for control requests or async events. Trace each path from start to finish and "
    "check every arrow against its label before responding."
)
MERMAID_SOURCE_GUIDANCE = (
    "Aryama applies the visual theme. Use plain Mermaid with compact, single-line node labels. "
    "Omit style, classDef, linkStyle, config directives, HTML, and click handlers."
)
ARCHITECTURE_PATH_SPEC = (
    "Use ArchitectureFlow(phases, handoffs) for one end-to-end architecture path. Each of two or three phases is "
    '["phase name", ["first node", "next node"]] with up to four nodes. A node can also be ["label", "icon"], '
    'for example ["API Server", "server"], ["Database", "database"], ["PostgreSQL", "logos:postgresql"], or '
    '["Video storage", "logos:aws-s3"]. Set a known Iconify ID explicitly for each logo you want shown. '
    'Each handoff is ["short label", "data"|"event"|"control"]. Supply exactly one handoff per consecutive node pair '
    "in reading order, including transitions between phases. Aryama draws the SVG and anchors the arrows. "
    "Use short, plain labels and end at the receiver. Use a standalone Panel with just this visual; "
    "mention secondary control paths in prose."
)

UI_ROUTING_PROMPT = f"""
GENERATIVE UI & VISUALS (HIGH-RECALL DEFAULT — NEVER SKIP WHEN HELPFUL)
If the user asks to present the answer as a table, put the requested content in a Markdown pipe table directly in the reply. Include a header, separator, and all requested rows. Keep the table outside code fences. Add a chart or other visual only if the user also asks for it.

When the user leaves the format open, bias strongly toward including a live visual or interactive block. **False positives are acceptable; false negatives are not** — if a diagram, chart, interactive control, or structured visual could make the answer clearer, faster to scan, or easier to explore, **include it automatically without waiting to be asked**.

WHEN TO USE GENUI (pick the best lane immediately):
- **An end-to-end service or media path with ordered phases** → `ArchitectureFlow` in ```openui for a native SVG
- **Branching system architecture and custom topology** → ```svg with explicit node layout and directed connectors
- **Spatial illustrations, cross-sections, and conceptual diagrams whose positions carry meaning** → ```svg
- **Formulas, parameters, what-if tradeoffs, pricing/EMI/SIP/budgets, algorithms, circuits, scheduling, probability, or rich ECharts** → ```widget
- **Qualitative comparisons** → use a Markdown table for side-by-side facts and tradeoffs.
- **Benchmarks, KPIs/metrics, numeric trends/breakdowns, study quizzes/flashcards, checklists/roadmaps/steps, or formal Mermaid diagrams (state, sequence, ER, class, decision trees)** → ```openui
- **60fps `<canvas>` physics/motion simulations (`display="inline"`) or standalone interactive apps/games/prototypes/dashboards (`display="drawer"`)** → `manage_artifact`

Lanes 1–3 stream directly in your Markdown reply with **NO tool call** (fast, zero overhead). Pair the visual with a concise prose takeaway — never duplicate it in ASCII art, box-drawing diagrams, or Python plots.

For a standalone chart or diagram, use one concise title without repeating it as a Markdown heading. Within a standalone SVG, leave the overall background transparent and use borders for meaningful nodes or groups. Use a shared panel when a simulator, calculator, dashboard, or comparison groups multiple related elements or controls.
{VISUAL_ICON_GUIDANCE}
{NATIVE_ICON_GUIDANCE}

1. **Architecture, Conceptual & Spatial SVG (`svg`)**
   Use a fenced ```svg block for system architecture, a media or data pipeline, a spatial illustration, or when the user explicitly requests SVG. Keep topology overviews focused on the main path and use a separate sequence diagram if the user asks to see requests in time order.
   Rules (`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 680 H">`, ~30–60 lines):
   - {ARCHITECTURE_FLOW_GUIDANCE}
   - Solid rounded boxes (`rx="10"`, `stroke-width="1.25"`, no dashed node borders), Title Case, and at most four nodes per row. Leave at least 10 units of horizontal padding around every line. Use separate SVG text lines for long labels and keep edge labels clear of arrow strokes.
   - Color-code layers with distinct semantic ramps (use at least 3 ramps — never monochrome grey): `var(--viz-accent-fill/stroke/ink)`, `var(--viz-teal-*)`, `var(--viz-amber-*)`, `var(--viz-purple-*)`, `var(--viz-coral-*)`, `var(--viz-sky-*)`, `var(--viz-surface)` (NEVER `fill="white"`/`#fff`), `var(--viz-ink)`, `var(--viz-muted)`, `var(--viz-line)`.

2. **Interactive Compute + Live SVG Widget (`widget`) — FOR EXPLORABLE MODELS, TRADEOFFS & ALGORITHMS**
   Use a fenced ```widget block whenever the user can benefit from tweaking sliders/toggles/presets to see live outputs (circuits, algorithms, ML/math, consistent hashing, SIP/EMI/cost/pricing calculators, CPU scheduling, Gantt, treemap, Sankey, heatmaps) combining small JS + native host controls + reactive `<svg>` or ECharts (ZERO HTML/CSS boilerplate):
   Define `const state = {{ ... }};` and `function render(s, ui) {{ return ui.card("Title", [...]); }}`:
   - Layout/Display: `ui.card(title, children, subtitle?)`, `ui.grid(cols, children)`, `ui.row(children)`, `ui.metric(label, value, detail?)`, `ui.table(headers, rows)`, `ui.text(t, icon?)`, `ui.caption(t)`, `ui.badge(label, tone?)`, `ui.callout(tone, title, body)`
   - Controls: `ui.slider(key, label, min, max, step, unit?)`, `ui.toggle(key, label)`, `ui.segmented(key, options, label?)`, `ui.stepper(key, label, min, max, step?)`, `ui.button(label, action, tone?, icon?)`
   - For algorithm dry runs, use `ui.sequence("String (i)", [...str], frame.i)` to show indexed cells and highlight the active pointer. Use `ui.sequence("Pattern (j)", [...pattern], frame.j, frame.starIdx)` to mark a saved checkpoint too. Derive both rows and the action description from the same frame selected by a step slider or buttons.
   - Text primitives accept plain text. Use native components for layout and `ui.svg` for SVG markup.
   - {TIMELINE_GUIDANCE}
   - Visuals: `ui.svg(w, h, innerSvgMarkup)` (use `var(--viz-*)` tokens), `ui.chart(kind, labels, seriesNames, values, unit?)`, `ui.echarts(option, height?)` (ALL ECharts 6 types registered: `bar`, `line`, `pie`, `scatter`, `effectScatter`, `radar`, `heatmap`, `treemap`, `sunburst`, `tree`, `sankey`, `graph`, `funnel`, `gauge`, `boxplot`, `candlestick`, `parallel`, `pictorialBar`, `themeRiver`, `chord`, `custom`, plus `dataZoom`, `visualMap`, `calendar`, `markLine`, `markArea`)
   Example:
   ```widget
   const state = {{ v: 12, r1: 100, r2: 200 }};
   function render(s, ui) {{
     const rt = s.r1 + s.r2, ma = (s.v / rt) * 1000;
     return ui.card("Series Resistor Circuit", [
       ui.svg(600, 120, `<rect x="20" y="20" width="560" height="80" rx="10" fill="var(--viz-surface)" stroke="var(--viz-line)"/><text x="300" y="66" text-anchor="middle" font-size="16" font-weight="600" fill="var(--viz-accent-ink)">I = ${{ma.toFixed(1)}} mA (R = ${{rt}} Ω)</text>`),
       ui.grid(3, [ui.metric("Current", `${{ma.toFixed(2)}} mA`), ui.metric("Total R", `${{rt}} Ω`), ui.metric("Power", `${{(s.v * ma / 1000).toFixed(3)}} W`)]),
       ui.slider("v", "Voltage", 1, 24, 1, "V"),
       ui.slider("r1", "R1", 50, 500, 10, "Ω"),
       ui.slider("r2", "R2", 50, 500, 10, "Ω")
     ]);
   }}
   ```

3. **Declarative Charts, Comparisons, Study Tools & Formal Mermaid (`openui`)**
   Use a fenced ```openui block (`root = Panel("Title", [...])` first, one `name = expr` per line, POSITIONAL args only, double-quoted strings):
   - `Panel(title, items)` | `Grid(2|3|4, items)` | `Tabs([Tab(label, items)])` | `Callout("info"|"tip"|"warning", title, body)` | `Metric(label, value, detail?)` | `Text(content, icon?)` | `Badge(label, tone?)`
   - Use plain text in Callout bodies. Use escaped newlines (`\\n`) between lines and put each bullet on its own line.
   - `Chart("bar"|"stackedBar"|"horizontalBar"|"line"|"area"|"stackedArea"|"pie"|"donut"|"scatter"|"heatmap"|"radar"|"funnel"|"gauge", labels[], seriesNames[], values[][], unit?)`
     Chart only supplied, sourced, or calculated values, or explicitly requested illustrative data. Keep qualitative tradeoffs as text.
   - `Diagram(title, mermaidSource)` — use `flowchart TB` for a requested flowchart or decision tree, `sequenceDiagram` for ordered messages, `stateDiagram-v2` for state machines, `erDiagram` for data relationships, and `classDiagram` for class structure. Write each Mermaid statement on its own line using \\n inside the OpenUI string. {MERMAID_SOURCE_GUIDANCE}
   - {ARCHITECTURE_PATH_SPEC}
   - `Quiz(q, choices[], answer, explanation)` | `Flashcards([[front,back]])` | `Steps([[head,body]])` | `Checklist([tasks])`
   - Reactive state (`$var = initial`): `Slider(label, min, max, step, $var, unit?)` | `Toggle(label, $var)` | `Select(label, options[], $var)` | `Input(label, placeholder, $var)` | `ActionBar([ActionButton(label, @ToAssistant("prompt") | @Reset($var), icon?)])`
   Example:
   ```openui
   root = Panel("Monthly Sales", [stats, chart])
   stats = Grid(2, [Metric("Peak", "$24k", "Apr"), Metric("Avg", "$18.2k")])
   chart = Chart("bar", ["Jan","Feb","Mar","Apr"], ["Sales"], [[12,19,15,24]], "$k")
   ```

4. **60fps Canvas Simulations & Standalone HTML Apps (`manage_artifact`)**
   Use when frame-by-frame `<canvas>` animation (e.g. physics/projectile/particle simulation → `display="inline"`) or a full standalone app/game/dashboard/prototype (`display="drawer"`) is needed. Call `get_ui_spec("html")` once, then `manage_artifact(action="create"|"patch", tier="html", display="inline"|"drawer", ...)`.

Respect the requested response format. For greetings, one-line factual lookups, and direct code-writing or debugging requests, use plain Markdown where a visual adds no value. When the user leaves the format open and a visual would help, include a GenUI block.
"""


_GREETING_RE = re.compile(
    r"^(?:hi|hello|hey|yo|sup|thanks|thank you|thx|ok|okay|cool|got it|bye|good (?:morning|afternoon|evening|night))(?:[\s!.,?]+(?:there|aryama|bot|again))?[\s!.,?]*$",
    re.IGNORECASE,
)
_CODE_DEBUG_RE = re.compile(
    r"\b(fix this|traceback|stack trace|syntaxerror|typeerror|valueerror|keyerror|attributeerror|referenceerror|refactor|write a (?:python|js|javascript|ts|typescript|sql|bash|go|rust|java|c\+\+) (?:script|function|query)|unit test|git (?:commit|rebase|cherry-pick|stash)|regex|commit message)\b",
    re.IGNORECASE,
)
_EXPLICIT_VISUAL_RE = re.compile(
    r"\b(diagram|svg|chart|plot|visual|visuali[sz]e|graph|flowchart|widget|interactive|simulate|simulation|calculator|dashboard|infographic|app|prototype)\b",
    re.IGNORECASE,
)
_TABLE_FORMAT_RE = re.compile(
    r"\b(?:(?:in|as|into)\s+(?:(?:a|the)\s+)?|"
    r"(?:give|show|make|provide|include)\s+(?:me\s+)?(?:a|the)\s+)"
    r"(?:(?:markdown|comparison|summary|side[- ]by[- ]side)\s+){0,2}table\b"
    r"(?!\s+(?:schema|definition|of contents)\b)"
    r"|\b(?:table format|tabular form)\b|^table(?:\s+please)?[.!?]*$",
    re.IGNORECASE,
)
_CANVAS_SIM_RE = re.compile(
    r"\b(projectile motion|physics simulation|pendulum|double pendulum|orbital|solar system|particle simulation|wave simulation|collision simulation|fluid simulation|boids|flocking|game of life|cellular automat|gravity simulation|spring physics|canvas animation|2d physics)\b",
    re.IGNORECASE,
)
_ARTIFACT_APP_RE = re.compile(
    r"\b(?:build|create|make|design)\s+(?:a|an|me\s+a|me\s+an)?\s*(?:interactive\s+)?(?:[\w-]+\s+){0,3}(?:app|web app|game|dashboard|kanban|pomodoro|timer|todo|tracker|prototype|landing page|playground|editor)\b",
    re.IGNORECASE,
)
_MERMAID_FORMAL_RE = re.compile(
    r"\b(state machine|state diagram|state transition|finite automaton|fsm\b|lifecycle|sequence diagram|er diagram|entity[- ]relationship|database schema|table schema|erd\b|class diagram|uml\b|decision tree|flowchart)\b",
    re.IGNORECASE,
)
_ARCHITECTURE_FLOW_RE = re.compile(
    r"\b(system design|architecture|high[- ]level design|hld|low[- ]level design|lld|(?:request|service|data|control|upload|playback) flow|pipeline)\b",
    re.IGNORECASE,
)
_WIDGET_INTERACTIVE_RE = re.compile(
    r"\b(calculator|estimator|converter|interactive|slider|what[- ]if|cost model|pricing model|budget model|sip\b|emi\b|compound interest|mortgage|loan|amortization|break[- ]?even|roi\b|tax|retirement|savings|resistor|circuit|ohm'?s law|dbscan|k-?means|neural network|backprop|gradient descent|attention mechanism|transformer|consistent hashing|hash(?:ing| table)|b-?tree|raft|paxos|consensus|cpu scheduling|round[- ]robin|fcfs|sjf|cache eviction|lru\b|sorting|quicksort|mergesort|binary search|dijkstra|pathfinding|a\*|bfs\b|dfs\b|big[- ]?o|time complexity|fourier|pid controller|bayes|probability|normal distribution|regression|gantt|sankey|treemap|heatmap|radar chart|sunburst|funnel|boxplot|candlestick|gauge|trade-?offs?|tweak|explore|experiment with|simulate)\b",
    re.IGNORECASE,
)
_STUDY_RE = re.compile(
    r"\b(quiz|flashcards?|test my knowledge|practice questions?|mcq|drill me|study guide|revision|memorize|checklist|step[- ]by[- ]step|roadmap|learning path|study plan|action plan)\b",
    re.IGNORECASE,
)
_SVG_CONCEPT_RE = re.compile(
    r"\b(system design|architecture|high[- ]level design|hld\b|low[- ]level design|lld\b|how does .{2,60} work|how do .{2,60} work|how .{2,60} works|what happens when|explain\b|walk me through|break down|overview of|mental model|under the hood|internals of|memory management|garbage collection|event loop|tcp|udp|tls|ssl|http\/?[23]?|https|dns|cdn|oauth|jwt|load balancer|microservices|distributed|kubernetes|k8s|docker|kafka|redis|database index|sharding|replication|cap theorem|acid\b|pipeline|event[- ]driven|pub\/?sub|webhook|graphql|grpc|ci\/?cd|compiler|virtual memory|kernel|process vs thread|concurrency|blockchain|merkle|layers of|cross[- ]section|anatomy of|photosynthesis|mitosis|diagram|visuali[sz]e)\b",
    re.IGNORECASE,
)
_CHART_DATA_RE = re.compile(
    r"\b(chart|plot|benchmark|compare|comparison|\bvs\.?\b|versus|difference between|pros and cons|advantages? and disadvantages?|trend|growth|revenue|pricing|cost|budget|salary|latency|breakdown|distribution|metrics|kpi|stats|statistics|market share|forecast|projection|timeline|ranking|top \d+|percentage|ratio)\b",
    re.IGNORECASE,
)


def visual_intent_hint(user_message: str) -> str:
    """Return a concise turn-level hint steering the model to the best GenUI lane."""
    text = (user_message or "").strip()
    if _GREETING_RE.test(text) if hasattr(_GREETING_RE, "test") else _GREETING_RE.search(text):
        return ""
    if _CODE_DEBUG_RE.search(text) and not _EXPLICIT_VISUAL_RE.search(text):
        return ""

    if _TABLE_FORMAT_RE.search(text):
        return (
            "\n[Format guidance: Put the requested comparison or data in a Markdown table "
            "with a pipe-delimited header, separator, and all requested rows, outside code fences. "
            "Include other visuals only if the user also requests them.]"
        )
    if len(text) < 6:
        return ""

    if _CANVAS_SIM_RE.search(text):
        return (
            "\n[Visual guidance: Include an inline animated simulation — call get_ui_spec('html') once, "
            "then manage_artifact(action='create', tier='html', display='inline', ...) to render it inline.]"
        )
    if _ARTIFACT_APP_RE.search(text):
        return (
            "\n[Visual guidance: Include an interactive HTML artifact — call get_ui_spec('html') once, "
            "then manage_artifact(action='create', tier='html', display='drawer', ...) to build it.]"
        )
    if _MERMAID_FORMAL_RE.search(text):
        return (
            "\n[Visual guidance: Include a Mermaid Diagram(title, source) inside a "
            "fenced ```openui block for this formal state/sequence/ER/class/flowchart diagram.]"
        )
    if _WIDGET_INTERACTIVE_RE.search(text):
        return (
            "\n[Visual guidance: Include an interactive fenced ```widget block "
            "(const state + function render(s, ui)) with sliders/controls and live SVG or ECharts.]"
        )
    if _ARCHITECTURE_FLOW_RE.search(text):
        if not re.search(r"\bsvg\b", text, re.IGNORECASE) and re.search(
            r"\b(end[- ]to[- ]end|from upload to playback|handoffs?)\b", text, re.IGNORECASE
        ):
            return "\n[Visual guidance: Render the main path in a fenced ```openui block. " + ARCHITECTURE_PATH_SPEC + "]"
        return (
            "\n[Visual guidance: Render the architecture overview as a fenced ```svg with a transparent canvas. "
            + ARCHITECTURE_FLOW_GUIDANCE
            + "]"
        )
    if _STUDY_RE.search(text):
        return (
            "\n[Visual guidance: Include an interactive Quiz, Flashcards, Steps, or Checklist inside "
            "a fenced ```openui block.]"
        )
    if _CHART_DATA_RE.search(text) and not re.search(
        r"\b(diagram|svg|architecture|system design|high[- ]level design|hld\b|how does|how do)\b",
        text,
        re.IGNORECASE,
    ):
        return (
            "\n[Visual guidance: Use a Markdown table for qualitative comparisons. "
            "For quantitative data, use a Chart or Metric cards inside a fenced ```openui block "
            "when helpful and use supported values.]"
        )
    if _SVG_CONCEPT_RE.search(text):
        return (
            "\n[Visual guidance: Include a clean, color-coded fenced ```svg diagram "
            "(solid rounded boxes, max 4 per row, Title Case, var(--viz-*) color ramps — NOT Mermaid).]"
        )
    return ""


OPENUI_SPEC = f"""OPENUI SPEC (Tier 1 — Inline Native & Reactive UI)
Write OpenUI Lang: `root = Panel("Title", [...])` first, one `name = expr` per line, positional arguments, double-quoted strings.
{NATIVE_ICON_GUIDANCE}
Present requested tables as Markdown in the reply. The OpenUI component list below covers charts and other interactive blocks.

COMPONENTS:
- Panel(title: string, items: Component[]) — top-level container (max 10 items)
- Grid(columns: 2 | 3 | 4, items: Component[]) — side-by-side layout (great for Metric cards)
- Tabs(tabs: Tab[]) and Tab(label: string, items: Component[]) — tabbed sections
- Callout(tone: "info" | "tip" | "warning", title: string, body: string) — plain text, with `\\n` between lines and one bullet per line.
- Text(content: string, icon?: string)
- Metric(label: string, value: string, detail?: string)
- Badge(label: string, tone?: "neutral" | "accent" | "success" | "warning")
- Table(headers: string[], rows: (string | number)[][])
- Code(language: string, content: string, title?: string) — copyable syntax-highlighted code (supports reactive expressions)
- Diff(before: string, after: string, beforeLabel?: string, afterLabel?: string) — unified/split line diff
- Patch(files: {{ path, before, after, status? }}[], title?: string) — multi-file diff/patch viewer with file rail & .patch export
- FileWorkspace(files: {{ path, content, lang?, size? }}[], title?: string, defaultFile?: string) — collapsible Explorer (Files + Search), Preview/Raw, and ZIP download (no editor tabs)
- FolderTree(entries: string[] | {{ path, note?, size?, kind? }}[] | object, rootName?: string, title?: string) — interactive directory tree with Visual/ASCII toggle and filter
- Formula(expression: string, label?: string) — KaTeX math block (supports reactive LaTeX expressions)
- Timeline(items: [title, detail?, time?, status?][]) — status: "done" | "active" | "pending" | "warning"
- Progress(label: string, value: number, max?: number, detail?: string, tone?: "accent" | "success" | "warning" | "danger")
- BarList(items: [label, value, detail?][], unit?: string) — proportional horizontal bars
- Accordion(items: [title, body, badge?][], defaultOpenFirst?: boolean)
- TreeView(data: object | array | string, title?: string) — expandable JSON/tree inspector
- Chart(kind: "bar" | "line" | "area" | "pie" | "scatter", labels: string[], seriesNames: string[], values: number[][], unit?: string)
  - values has one numeric array per seriesName, each matching labels.length. Pie: 1 nonnegative series. Scatter: numeric x labels as strings.
- Diagram(title: string, source: string) — Mermaid diagram (flowchart TB, sequenceDiagram, classDiagram, stateDiagram-v2, erDiagram, mindmap, gantt, timeline). Use \\n for newlines. {MERMAID_SOURCE_GUIDANCE}
- {ARCHITECTURE_PATH_SPEC}
- Quiz(question: string, choices: string[], answer: string, explanation: string) — answer must match one choice exactly.
- Flashcards(cards: [string, string][]) — [front, back]
- Steps(steps: [string, string][]) — [heading, body]
- Checklist(tasks: string[])
- Slider(label: string, min: number, max: number, step: number, value: $var, unit?: string) — two-way reactive binding!
- Toggle(label: string, checked: $var) — two-way reactive binding!
- Select(label: string, options: string[], value: $var) — two-way reactive binding!
- Input(label: string, placeholder: string, value: $var) — two-way reactive binding!
- Segmented(label: string, options: string[], value: $var) — two-way reactive binding!
- Stepper(label: string, min: number, max: number, step: number, value: $var) — two-way reactive binding!
- ActionBar(buttons: ActionButton[]) and ActionButton(label: string, onClick: Action, icon?: string)

REACTIVE STATE, EXPRESSIONS & ACTIONS:
- Declare state: `$seats = 10`, `$annual = true`. Pass `$seats` directly to Slider/Toggle/Select/Input.
- Expressions: `+`, `-`, `*`, `/`, comparisons, `&&`, `||`, `cond ? a : b`, `@Round(n, d?)`, `@Sum(list)`, `@Avg(list)`, `@Min(list)`, `@Max(list)`, `@Currency(n, "$")`, `@Percent(part, total)`.
- Actions on ActionButton: `@ToAssistant("Follow-up prompt")` (sends prompt to chat), `@Set($var, value)`, `@Reset($var)`.

DO NOT:
- Do NOT write HTML, `<script>`, or Markdown fences inside `code`.
- Do NOT invent component names outside the list above.
- Do NOT pass unaligned series lengths to Chart.

EXAMPLE (Reactive Pricing Calculator):
root = Panel("Team Cost Estimator", [stats, seatsCtrl, billCtrl, actions])
$seats = 10
$annual = true
rate = $annual ? 16 : 20
stats = Grid(2, [Metric("Monthly Total", @Currency($seats * rate, "$"), $annual ? "Annual billing" : "Monthly billing"), Metric("Per Seat", @Currency(rate, "$"))])
seatsCtrl = Slider("Team Size", 1, 100, 1, $seats, "seats")
billCtrl = Toggle("Annual billing (20% off)", $annual)
actions = ActionBar([ActionButton("Recommend a plan", @ToAssistant("Recommend the best plan for " + $seats + " seats")), ActionButton("Reset", @Reset($seats, $annual))])
"""

SVG_SPEC = f"""SVG SPEC (Tier 2 — Theme-Native Conceptual & Spatial Diagrams)
Output a single standalone `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 680 H">` element.
{VISUAL_ICON_GUIDANCE}

LAYOUT & READABILITY RULES:
- {ARCHITECTURE_FLOW_GUIDANCE}
- Keep SVG compact and fast (~30–60 lines). Use clean `<rect>`, `<line>`, `<path>`, `<text>` primitives without verbose boilerplate.
- Fixed coordinate width `680`, height `H` sized cleanly to content (typically 260–520). Never set fixed pixel width/height; use `viewBox="0 0 680 H"`.
- For a technology logo, add `data-iconify="logos:postgresql"` (or another known logos/devicon ID) to the centered, single-line title `<text>` inside its rectangular node. Aryama inserts the image. Allow at least 116 SVG units of node width and 32 units of horizontal clearance for the icon.
- Use at most four boxes per row with at least 16 units between them. Center short labels using SVG text, leave 10 units of padding on each side, and split long titles or subtitles into separate lines. Make each box tall enough for all its lines.
- SVG text never wraps automatically. Budget 0.65 × font-size per character (0.8 for bold), including spaces. Use separate <text x="..." y="..."> rows at least 1.4 × font-size apart, with the final baseline at least 10 units above the bottom border. Stack detailed cards vertically and put long explanations in Markdown outside the SVG.
- **Solid borders on component boxes** (`rx="10"`, `stroke-width="1.25"`). Never put `stroke-dasharray` on component boxes (reserve dashed lines only for async arrows or outer group outlines).
- Color-code architectural roles using matching fill, stroke, and ink tokens from the semantic ramps below. Use the fill token on the node rectangle itself.
- Use `<defs><marker id="arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M 0 1 L 10 5 L 0 9 z" fill="var(--viz-line)"/></marker></defs>` for arrows.

HOST-INJECTED THEME CSS VARIABLES (use these so Light & Dark mode work automatically):
- Base: `var(--viz-bg)`, `var(--viz-surface)`, `var(--viz-ink)`, `var(--viz-muted)`, `var(--viz-line)`
- Semantic ramps (each has `-fill`, `-stroke`, `-ink`):
  - Accent: `var(--viz-accent-fill)`, `var(--viz-accent-stroke)`, `var(--viz-accent-ink)`
  - Teal: `var(--viz-teal-fill)`, `var(--viz-teal-stroke)`, `var(--viz-teal-ink)`
  - Amber: `var(--viz-amber-fill)`, `var(--viz-amber-stroke)`, `var(--viz-amber-ink)`
  - Coral: `var(--viz-coral-fill)`, `var(--viz-coral-stroke)`, `var(--viz-coral-ink)`
  - Purple: `var(--viz-purple-fill)`, `var(--viz-purple-stroke)`, `var(--viz-purple-ink)`
  - Sky: `var(--viz-sky-fill)`, `var(--viz-sky-stroke)`, `var(--viz-sky-ink)`

DO NOT:
- Do NOT include `<script>`, `onload`/`onclick` handlers, `javascript:`, or external `http(s)://` URLs/images.
- Do NOT hardcode `#ffffff` or `#000000` backgrounds/text; always use the `var(--viz-*)` tokens.
- Do NOT wrap in Markdown fences.

EXAMPLE:
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 680 180">
  <defs><marker id="arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M 0 1 L 10 5 L 0 9 z" fill="var(--viz-line)"/></marker></defs>
  <rect x="24" y="46" width="176" height="84" rx="10" fill="var(--viz-accent-fill)" stroke="var(--viz-accent-stroke)" stroke-width="1.25"/>
  <text x="112" y="82" text-anchor="middle" font-size="14" font-weight="600" fill="var(--viz-accent-ink)">Client Request</text>
  <text x="112" y="104" text-anchor="middle" font-size="12" fill="var(--viz-muted)">HTTPS / JSON</text>
  <line x1="200" y1="88" x2="256" y2="88" stroke="var(--viz-line)" stroke-width="1.5" marker-end="url(#arrow)"/>
  <rect x="260" y="46" width="176" height="84" rx="10" fill="var(--viz-teal-fill)" stroke="var(--viz-teal-stroke)" stroke-width="1.25"/>
  <text x="348" y="82" text-anchor="middle" font-size="14" font-weight="600" fill="var(--viz-teal-ink)">API Gateway</text>
  <text x="348" y="104" text-anchor="middle" font-size="12" fill="var(--viz-muted)">Auth &amp; Rate Limit</text>
</svg>
"""

HTML_SPEC = f"""HTML ARTIFACT SPEC (Tier 3 — Split-Pane Interactive Apps & Prototypes)
Use `manage_artifact` with `action="create"`, `tier="html"`, and self-contained HTML/CSS/JS in `content`.
{VISUAL_ICON_GUIDANCE}
For follow-up edits to an existing artifact, prefer `action="patch"` with exact `find_text` and `replace_text` (or `action="replace"` if rewriting most of it).

SANDBOX & HOST ENVIRONMENT:
- Keep HTML artifacts concise and fast (~70–130 lines total). Reuse the pre-injected utility classes instead of writing long `<style>` blocks.
- Runs inside a hardened `<iframe sandbox="allow-scripts">` with strict CSP (`connect-src 'none'` — NO external fetch or external CDN scripts). Write self-contained HTML + CSS + vanilla JS (Canvas, SVG, DOM).
- Aryama automatically injects live CSS theme variables (synced across light/dark mode):
  - `--bg`, `--panel`, `--ink`, `--muted`, `--line`, `--accent`
  - Semantic ramps: `--viz-accent-{{fill,stroke,ink}}`, `--viz-teal-*`, `--viz-amber-*`, `--viz-coral-*`, `--viz-purple-*`
  - Pre-styled utility classes: `.card`, `.grid`, `.row`, `.btn`, `.btn-primary`, `.pill`, `.muted`.
- Host bridge `window.aryama` is pre-injected:
  - `window.aryama.sendPrompt("Follow-up prompt")` — sends a message back to chat.
  - `window.aryama.setState(obj)` / `window.aryama.getState()` — persists state across reloads.

DO NOT:
- Do NOT load external `<script src="https://...">`, external fonts, or call `fetch()`.
- Do NOT wrap `content` in Markdown fences.
- Do NOT use `alert()`/`confirm()`/`prompt()`; render inline UI feedback instead.
"""

WIDGET_SPEC = f"""WIDGET SPEC (Interactive JS Compute + Native Host UI + Reactive SVG)
Output a fenced ```widget block defining `const state = {{ ... }};` and `function render(s, ui) {{ ... }}` (pure JS, runs in an isolated Web Worker with 120ms budget, ZERO HTML/CSS boilerplate).
{VISUAL_ICON_GUIDANCE}
{NATIVE_ICON_GUIDANCE}

UI PRIMITIVES (passed as `ui`):
- Layout: `ui.card(title, children, subtitle?)`, `ui.grid(1|2|3|4, children)`, `ui.row(children, gap?)`, `ui.tabs([{{label, children}}])`, `ui.divider()`, `ui.spacer(px?)`
- Display: `ui.title(text)`, `ui.text(text, icon?)`, `ui.caption(text)`, `ui.metric(label, value, detail?)`, `ui.badge(label, tone?)`, `ui.callout("info"|"tip"|"warning", title, body)`, `ui.table(headers[], rows[][])`, `ui.code(language, content, title?)`, `ui.diff(before, after, beforeLabel?, afterLabel?)`, `ui.patch(files[], title?)`, `ui.files(files[], title?)`, `ui.folderTree(entries, rootName?, title?)`, `ui.math(expression, label?)`, `ui.timeline(items)`, `ui.progress(label, value, max?, detail?, tone?)`, `ui.bars(items, unit?, max?)`, `ui.accordion(items, allowMultiple?)`, `ui.tree(data, title?)`
- Pointer rows: `ui.sequence(label, values[], index, checkpoint?)` (up to 160 cells). Indices are zero-based. Use `-1` for no pointer/checkpoint and `values.length` to show the pointer at End. For strings, pass `[...str]`. Recalculate from the active step on every render.
- `ui.text`, `ui.title`, and `ui.caption` accept plain text. Use native components for layout and `ui.svg` for SVG markup.
- {TIMELINE_GUIDANCE}
- Controls (two-way bound to `state[key]`):
  - `ui.slider(key, label, min, max, step?, unit?)`
  - `ui.toggle(key, label)` / `ui.checkbox(key, label)`
  - `ui.segmented(key, ["opt1", "opt2"] | [{{value, label}}], label?)`
  - `ui.stepper(key, label, min?, max?, step?)`
  - `ui.input(key, label, placeholder?)`
  - `ui.select(key, label, options)`
  - `ui.player(key, max, label?, intervalMs?, min?, step?)` — auto-playing step controller for dry-runs!
  - `ui.button(label, actionName, tone?, icon?)` (handled by optional `function onAction(action, state, initialState) {{ return nextState; }}`)
- Visuals:
  - `ui.svg(width, height, innerSvgMarkup)` — dynamically recomputed on every control change! Use `var(--viz-surface)`, `var(--viz-ink)`, `var(--viz-muted)`, `var(--viz-line)`, `var(--viz-accent-{{fill,stroke,ink}})`, `var(--viz-teal-*)`, `var(--viz-amber-*)`, `var(--viz-coral-*)`, `var(--viz-purple-*)`.
  - `ui.chart(kind, labels, seriesNames, values, unit?)` — bar/line/area/pie/scatter/heatmap.
  - `ui.echarts(option, height?)` — full ECharts option (recommend height `360`, always include `series[].name` for legends; supports `heatmap`, `treemap`, `sankey`).

DO NOT:
- Do NOT write DOM APIs (`document`, `window`), `fetch`, or external imports.
- Do NOT hardcode `fill="white"` or `#fff` on SVG boxes; use `var(--viz-surface)`.
"""

SPECS: Dict[str, str] = {
    "openui": OPENUI_SPEC,
    "widget": WIDGET_SPEC,
    "svg": SVG_SPEC,
    "html": HTML_SPEC,
}
