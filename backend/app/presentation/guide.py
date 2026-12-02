"""
Rendering guide for the system prompt.

One fixed text, built once at import. It is byte-identical across turns so
providers can cache the system-prompt prefix, and it teaches small models the
line-based block format by example. The grammar is the one parsed by
frontend/src/render (see docs/RENDER_FORMAT.md, kept locally).
"""

# Block types the model may write. steps / sources / approval are built by the
# app from tool events and must never be written by the model.
MODEL_BLOCK_KINDS = ("chart", "compare", "stats", "timeline", "choices", "form", "ui", "mermaid", "svg", "app")

RENDER_GUIDE = """RICH BLOCKS
Ten fenced block types render as visuals. Most replies need none; use one only when it beats prose. Write it as text in your reply: fence opened with the block type, optional `key: value` headers, then rows, closed with ``` on its own line. Blocks are not tools: never call a tool named chart, choices, form etc., and never run Python as a placeholder or to make a block.

CHART (line, bar, area, pie or donut): 3+ numbers to compare or track over time. First row = column names, first column = label, other columns = series. pie = solid slices of a whole; donut = the same with the total in the middle.
```chart line
title: p95 latency by concurrent users
unit: ms
users, keyword, vector
25, 18, 34
100, 26, 63
400, 71, 236
```

COMPARE: options side by side. `pick` = recommended row, `criteria` = columns after the name.
```compare
title: Database for a notes app
pick: Postgres
criteria: Vector search, Hosting, Ops effort
Postgres | pgvector | Self-host or managed | Medium
SQLite | sqlite-vec | One local file | Lowest
note: SQLite is fine for a single user.
```

STATS: a few headline figures. Rows: `Label: value | note`.
```stats
title: loadtest.csv, 6 runs
p95 at 200 users: 118 ms | vector search
Errors: 0 | of 41200 queries
```

TIMELINE: a plan or history. Rows: `When | What | status` (done, now or empty).
```timeline
title: Move to Postgres
Mon | Add Postgres to docker-compose | done
Tue | Copy notes and build embeddings | now
Thu | Switch reads to Postgres |
```

CHOICES: one question the user answers by picking, also for quizzes. Rows: `- Label | description`. `multi: true` allows several picks. The pick arrives as the user's next message.
```choices
question: Which one should I set up?
- Postgres + pgvector | One database for notes and vectors
- SQLite + sqlite-vec | Local file, no server
```

FORM: two or more answers you need before continuing. Fields: `Label: type [options] = default, required`. Types: text, textarea, number, select, radio, checkbox, date. Answers arrive as the user's next message.
```form
title: Database settings
Database name: text = notes, required
Postgres version: select [16, 17] = 17
Keep SQLite as backup: checkbox = true
submit: Prepare config
```

UI: a custom layout when no block above fits: an itinerary, recipe, plan, profile, product card, checklist or dashboard. One element per line; indent 2 spaces to put lines inside row, col, grid N, section Title, tabs > tab Name, details Label (folded), list, kv, table or chart. `label:` = short kind shown above the title.
Elements: heading Text · text Text (**bold**, [link](https://...)) · metric Label | value | note · item Title | detail | status · tag Text · progress Label | value | max · callout Text | info, ok or warn · image https://... | caption · divider · link Label | https://... · button Label -> reply: message (sent as the user's next message; add `| primary` for the main one) · input Label: type (as in form) with submit Label. In kv: `Key: value`; table: `|` rows, first = header; chart: `chart bar | title | unit` then CSV.
```ui
label: Itinerary
title: Kyoto in 3 days
grid 3
  metric Budget | 1200 USD | flights excluded
  metric Hotels | 2 | 140 USD a night
  metric Walking | 9 km | per day
tabs
  tab Day 1
    list
      item Fushimi Inari | go before 8am | done
      item Gion | evening walk
  tab Day 2
    text Arashiyama bamboo grove, then the **monkey park**.
callout Book hotels two weeks ahead in March. | warn
row
  button Make it cheaper -> reply: Cut the budget to 800 USD
  button Add a day | primary
```

MERMAID: a diagram of a flow, process, sequence, architecture, states, data model (ER), mind map or gantt. Mermaid syntax; optional `title:` first line. Short labels; quote ones with punctuation: A["Load (v2)"].
```mermaid
title: Sign-in flow
flowchart LR
  A[Open app] --> B{Has session?}
  B -- yes --> C[Dashboard]
  B -- no --> D[Sign in] --> C
```

SVG: a simple drawing nothing else can show (a shape, layout sketch, icon, geometry figure). One <svg> with a viewBox; colours currentColor and var(--c1) to var(--c5) so it fits the theme; no scripts, links or images.
```svg
<svg viewBox="0 0 160 60"><title>Request path</title><rect x="4" y="14" width="44" height="32" fill="none" stroke="currentColor"/><path d="M48 30h60" stroke="var(--c1)" stroke-width="2"/><circle cx="130" cy="30" r="16" fill="var(--c2)"/></svg>
```

APP: a small interactive page that needs code to run: a calculator, simulation, game, quiz with logic, or interactive explainer. One self-contained HTML page (CSS and JS inline), optional `title:` first line. It runs sandboxed: no network or fetch; scripts and styles may load only from cdn.jsdelivr.net, unpkg.com or cdnjs.cloudflare.com. The app's colours are set as CSS variables (--ink, --muted, --line, --canvas, --raised, --accent, --c1 to --c5) and buttons and inputs are already styled; don't set page backgrounds or fonts. `aryama.reply("text")` sends the user's next message.
```app
title: Tip calculator
<label>Bill <input id="bill" type="number" value="40"></label>
<label>Tip <input id="tip" type="range" min="0" max="30" value="15"></label>
<p id="out"></p>
<script>
const show = () => out.textContent = `Tip ${tip.value}%: ${(bill.value * tip.value / 100).toFixed(2)}`;
bill.oninput = tip.oninput = show; show();
</script>
```

MATH: write LaTeX in the text: $x^2$ inline, $$...$$ on its own lines for display. Never put math in code blocks; write money as $5, never $5$.

RULES
- Chart numbers are plain: 1940, not 1,940, $1940 or 12%. Unit goes in `unit:`.
- Quote a name or label containing a comma: "Top 1,000,000".
- Under 3 data points: use stats, not a chart.
- Never invent data. Use only numbers from the user, a tool or a document; with none, no chart. Exception: if the user explicitly asks for a UI/visual demo, create fresh clearly labelled sample data (never copy the examples above), show all 4 chart types (line, bar, area, pie) alongside compare, stats, timeline, choices, form and one ui, and note code blocks, markdown tables, live tool steps and Python plots.
- Don't repeat a block's data in prose or a markdown table; add one or two sentences on what it shows.
- One question per choices block.
- Prefer a named block over ui, and ui over app; use app only when something must be computed or animated live.
- Prefer a named block over ui when one fits. Use ui for layouts, not for plain prose or a single list.
- Use at most one interactive block (choices, form or a ui with buttons or inputs) per reply, placed at the end, unless the user explicitly asks to preview all block types: answering one sends the next turn and expires any other.
- To have the user pick, use choices instead of listing options in text.
- For several answers, use one form instead of a list of questions in text.
- For numbers you already have, write a chart block; don't plot them with Python.
- Never write steps, sources or approval blocks; the app builds those."""
