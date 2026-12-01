"""
Rendering guide for the system prompt.

One fixed text, built once at import. It is byte-identical across turns so
providers can cache the system-prompt prefix, and it teaches small models the
line-based block format by example. The grammar is the one parsed by
frontend/src/render (see docs/RENDER_FORMAT.md, kept locally).
"""

# Block types the model may write. steps / sources / approval are built by the
# app from tool events and must never be written by the model.
MODEL_BLOCK_KINDS = ("chart", "compare", "stats", "timeline", "choices", "form")

RENDER_GUIDE = """RICH BLOCKS
Six fenced block types render as visuals. Most replies need none; use one only when it beats prose. Write it as text in your reply: fence opened with the block type, optional `key: value` headers, then rows, closed with ``` on its own line. Blocks are not tools: never call a tool named chart, choices, form etc., and never run Python as a placeholder or to make a block.

CHART (line, bar, area or pie): 3+ numbers to compare or track over time. First row = column names, first column = label, other columns = series.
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

RULES
- Chart numbers are plain: 1940, not 1,940, $1940 or 12%. Unit goes in `unit:`.
- Quote a name or label containing a comma: "Top 1,000,000".
- Under 3 data points: use stats, not a chart.
- Never invent data. Use only numbers from the user, a tool or a document; with none, no chart. Exception: if the user explicitly asks for a UI/visual demo, create fresh clearly labelled sample data (never copy the examples above), show all 4 chart types (line, bar, area, pie) alongside compare, stats, timeline, choices and form, and note code blocks, markdown tables, live tool steps and Python plots.
- Don't repeat a block's data in prose or a markdown table; add one or two sentences on what it shows.
- One question per choices block.
- Use at most one interactive block (choices or form) per reply, placed at the end, unless the user explicitly asks to preview all block types: answering one sends the next turn and expires any other.
- To have the user pick, use choices instead of listing options in text.
- For several answers, use one form instead of a list of questions in text.
- For numbers you already have, write a chart block; don't plot them with Python.
- Never write steps, sources or approval blocks; the app builds those."""
