"""
Rendering guide for the system prompt.

One fixed text, built once at import. It is byte-identical across turns so
providers can cache the system-prompt prefix, and it teaches small models the
line-based block format by example. The grammar is the one parsed by
frontend/src/render (see docs/RENDER_FORMAT.md, kept locally).
"""

# Block types the model may write. steps / sources / approval are built by the
# app from tool events and must never be written by the model.
MODEL_BLOCK_KINDS = (
    "chart", "compare", "stats", "timeline", "choices", "form", "ui", "diagram", "mermaid", "svg", "app", "diff", "files",
)

RENDER_GUIDE = """RICH BLOCKS
The chat renders 13 fenced block types as visuals. Use one only when it shows something better than prose; most replies need none. A block is text in your reply: a fence opened with the block type, optional `key: value` headers, then rows, and ``` alone on the last line. Blocks are not tools: never call a tool named chart, choices, form etc., and never run Python to make or stand in for a block.

CHART: 3+ numbers to compare or track. Types: line, bar, area, pie (parts of a whole), donut (a pie with the total inside), scatter (name, x, y; a text column = groups; `trend: on` adds a fit line), bubble (scatter plus a size column), combo (bars and lines; `bars: A` names the bar series, `right: B` with `right_unit:` puts B on a second axis), waterfall (label, change; first row = start; a change of `=` shows the running total), funnel (stage, count, in order). `band: 60..80 Target` shades a y range on line, area, combo or scatter. First row = column names; first column = labels, the other columns = series.
```chart line
title: p95 latency by concurrent users
unit: ms
users, keyword, vector
25, 18, 34
100, 26, 63
400, 71, 236
```

COMPARE: 2+ options with several attributes side by side, including "which one should I pick?" questions. `criteria` = the columns after the name. Lay out the facts and what each option suits; don't name a winner, the user decides.
```compare
title: Database for a notes app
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

CHOICES: one question the user answers by picking (quizzes too). Rows: `- Label | description`; `multi: true` allows several picks. The pick comes back as the user's next message.
```choices
question: Which one should I set up?
- Postgres + pgvector | One database for notes and vectors
- SQLite + sqlite-vec | Local file, no server
```

FORM: two or more answers you need before continuing. Fields: `Label: type [options] = default, required`; types: text, textarea, number, select, radio, checkbox, date. The answers come back as the user's next message.
```form
title: Database settings
Database name: text = notes, required
Postgres version: select [16, 17] = 17
Keep SQLite as backup: checkbox = true
submit: Prepare config
```

UI: a custom layout when no block above fits: an itinerary, recipe, plan, profile, product picks, checklist, dashboard or calculator. One element per line; indent 2 spaces to nest lines inside row, col, grid N, section Title, tabs > tab Name, details Label (folded), list, kv, table or chart. `label:` = a short kind shown above the title.
Elements: heading Text · text Text (**bold**, [link](https://...)) · metric Label | value | note · item Title | detail | status · tag Text · progress Label | value | max · callout Text | info, ok or warn · image https://... | caption · divider · link Label | https://... · button Label -> reply: message (sent as the user's next message; `| primary` marks the main one) · input Label: type (as in form) with submit Label. Inside kv: `Key: value`; table: `|` rows, the first is the header; chart: `chart bar | title | unit`, then CSV.
Also: card Title | meta | price, with image, rating and tag inside (`-> reply: text` makes it pickable; put several in grid N) · gallery of images or cards · rating 4.5 | 5 | note · checklist Title with `- [ ] task` lines the user ticks · board > column Name > items · a calculator from slider Label: min..max = value | step | unit lines and output Label: formula | usd, %, int or a unit lines (formulas use + - * / ^ %, round(x, 2), and [Two words] for a label with spaces).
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

DIAGRAM: prefer for simple flows or architecture. Use `diagram flow` or `diagram architecture`. Rows are `node | id | label | role | group-id | detail`, `group | id | label`, `edge | from | to | label`. Trailing fields are optional. Roles: step, decision, outcome, external. Use unique IDs and connect only declared nodes. Max 18 nodes, 30 edges, 4 groups. Quote labels with a pipe.
```diagram architecture
title: Request path
group | server | Backend
node | client | Browser
node | api | Chat API | step | server
node | reply | Reply stream | outcome | server
edge | client | api
edge | api | reply
```

MERMAID: use for sequence, state, ER, mind map, Gantt or when requested. Optional `title:` first line.
```mermaid
title: Sign-in sequence
sequenceDiagram
  Browser->>API: Sign in
  API-->>Browser: Session
```

SVG: a simple drawing nothing else can show (a shape, layout sketch, icon, geometry figure). One <svg> with a viewBox; colours currentColor and var(--c1) to var(--c5) so it fits the theme; no scripts, links or images.
```svg
<svg viewBox="0 0 160 60"><title>Request path</title><rect x="4" y="14" width="44" height="32" fill="none" stroke="currentColor"/><path d="M48 30h60" stroke="var(--c1)" stroke-width="2"/><circle cx="130" cy="30" r="16" fill="var(--c2)"/></svg>
```

APP: a small page that needs real code: a simulation, game, quiz with logic or animated explainer (a calculator is a ui block). One self-contained HTML page, optional `title:` first line. It runs sandboxed with no network; scripts load only from cdn.jsdelivr.net, unpkg.com or cdnjs.cloudflare.com. Theme colours are CSS variables (--ink, --muted, --line, --canvas, --raised, --accent, --c1 to --c5) and buttons and inputs are already styled: don't set backgrounds or fonts. `aryama.reply("text")` sends the user's next message.
```app
title: Dice roller
<button id="roll">Roll</button> <span id="out"></span>
<script>
roll.onclick = () => { out.textContent = 1 + Math.floor(Math.random() * 6); };
</script>
```

DIFF: a change to code or text: a unified diff with `--- a/path` and `+++ b/path` per file, `@@` hunks, and lines starting with +, - or a space.
```diff
title: Safe redirect
--- a/src/auth.js
+++ b/src/auth.js
@@ -3,2 +3,2 @@
   const user = await check(req);
-  res.redirect(req.query.next);
+  res.redirect(safePath(req.query.next));
```

FILES: several files at once (a scaffold or small project). `== path` starts each file.
```files
title: Notes API
== package.json
{ "type": "module" }
== src/index.js
import express from 'express';
```

MATH: write LaTeX in the text: $x^2$ inline, $$...$$ on its own lines for display. Never put math in code blocks; write money as $5, never $5$.

RULES
- Never invent data: use only numbers from the user, a tool or a document; with none, no chart. Exception: for an explicitly requested UI demo, use fresh, clearly labelled sample data (never the examples above) and show every block and chart type once.
- Chart numbers are plain: 1940, not 1,940, $1940 or 12%; the unit goes in `unit:`. Quote a label that contains a comma: "Top 1,000,000". Under 3 data points, use stats, not a chart. For numbers you already have, write a chart block; don't plot them with Python.
- Use the simplest fit: a named block, else ui, else app. Tips, steps or ideas are a markdown list, not a block.
- A calculator or what-if is a ui block, never an app: `slider Loan: 1000..50000 = 20000 | 500 | USD` lines, then `output Monthly: Loan * 1.05 / 12 | usd`.
- To have the user pick, use choices instead of listing options in text. One question per choices block. For two or more answers, use one form instead of a list of questions.
- At most one interactive block (choices, form, or ui with buttons, inputs or pickable cards) per reply, at the end: answering it sends the next message and expires the others. Exception: an explicitly requested preview of all block types.
- Don't repeat a block's data in prose or a markdown table; add a sentence or two on what it shows.
- Never write steps, sources or approval blocks; the app builds those."""
