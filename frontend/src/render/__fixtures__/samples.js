// Sample replies from docs/demos/render-styles-demo.html, used by the parser tests.
const F = '```';
const T = (s) => s.replace(/~~~/g, F);

export const COMPARE = T(`~~~compare
title: Database for a notes app with semantic search
pick: Postgres
criteria: Vector search, Hosting, Ops effort, Best for
Postgres | pgvector extension | Self-host or managed | Medium | One store for notes and vectors
MongoDB | Atlas Vector Search | Atlas | Low on Atlas | Document-shaped notes
SQLite | sqlite-vec extension | One local file | Lowest | Single-user or offline apps
note: SQLite is fine for a single user.
~~~`);

export const CHOICES = T(`~~~choices
question: Which one should I set up?
- Postgres + pgvector | One database for notes and vectors
- MongoDB Atlas | Managed, vector search built in
- SQLite + sqlite-vec | Local file, no server
~~~`);

export const STATS = T(`~~~stats
title: loadtest.csv, 6 runs
p95 at 200 users: 118 ms | vector search
Peak throughput: 1,940 q/s | HNSW index
Errors: 0 | of 41,200 queries
Index build: 3 min 12 s | 200k vectors
~~~`);

export const CHART = T(`~~~chart line
title: p95 latency by concurrent users
unit: ms
users, keyword, vector
25, 18, 34
50, 21, 41
100, 26, 63
200, 39, 118
400, 71, 236
800, 140, 512
~~~`);

export const TIMELINE = T(`~~~timeline
title: Move from SQLite to Postgres
Mon | Add Postgres and pgvector to docker-compose | done
Mon | Write the migration script | done
Tue | Copy notes and build embeddings | now
Tue | Build the HNSW index |
Wed | Run both databases side by side |
Thu | Switch reads to Postgres |
Thu | Remove SQLite |
~~~`);

export const FORM = T(`~~~form
title: Database settings
description: Used for the docker-compose service and the app config.
Database name: text = notes, required
Postgres version: select [16, 17] = 17
Embedding size: number = 768, required
Index: radio [HNSW, IVFFlat] = HNSW
Keep SQLite as backup: checkbox = true
Notes: textarea
submit: Prepare config
~~~`);

export const ALL = { chart: CHART, compare: COMPARE, stats: STATS, timeline: TIMELINE, choices: CHOICES, form: FORM };

export const REPLY = T(`For about 200k notes with semantic search, **Postgres with pgvector** is the safest fit.

${COMPARE}

SQLite is fine if the app stays single-user.

${CHOICES}`);
