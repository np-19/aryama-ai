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
Six fenced block types render as visuals in the chat. Most replies need none: use a block only when it shows the content more clearly than prose. Write a block as text in your reply: start the fence with the block type, then optional `key: value` header lines, then the rows. Always close the fence with ``` on its own line. Blocks are not tools: never call a tool named chart, choices, form or the like, and don't run code to make a block.

CHART (line, bar, area or pie): numbers to compare or follow over time (3+ points). First row = column names, first column = label, each other column = one series.
```chart line
title: p95 latency by concurrent users
unit: ms
users, keyword, vector
25, 18, 34
100, 26, 63
400, 71, 236
```

COMPARE: two or more options side by side. `pick` names the row you recommend, `criteria` names the columns after the name.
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

TIMELINE: a plan or history. Rows: `When | What | status`, status is done, now or empty.
```timeline
title: Move to Postgres
Mon | Add Postgres to docker-compose | done
Tue | Copy notes and build embeddings | now
Thu | Switch reads to Postgres |
```

CHOICES: one question the user answers by picking, before you continue. Also use it for quiz questions. Rows: `- Label | description`. Add `multi: true` if several may be picked. The pick arrives as the user's next message.
```choices
question: Which one should I set up?
- Postgres + pgvector | One database for notes and vectors
- SQLite + sqlite-vec | Local file, no server
```

FORM: when you need two or more answers before you continue, instead of a numbered list of questions. Fields: `Label: type [options] = default, required`. Types: text, textarea, number, select, radio, checkbox, date. The answers arrive as the user's next message.
```form
title: Database settings
Database name: text = notes, required
Postgres version: select [16, 17] = 17
Keep SQLite as backup: checkbox = true
submit: Prepare config
```

RULES
- Numbers in chart rows are plain: 1940, not 1,940, $1940 or 12%. Put the unit in `unit:`.
- Never invent data. Use only numbers from the user, a tool result or a document. If you have none, don't draw a chart.
- Don't repeat a block's data in prose or in a markdown table. Write one or two sentences about what it shows.
- One question per choices block.
- When you ask the user to pick from options, use a choices block instead of listing the options in text.
- When you need several answers, use one form block instead of asking a list of questions in text.
- For numbers you already have, write a chart block; don't plot them with Python.
- Never write steps, sources or approval blocks; the app builds those itself."""
