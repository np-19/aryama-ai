// Sample conversation for the render preview: the three turns from
// docs/demos/render-styles-demo.html, plus a pie and an area chart.
const F = '```';
const T = (s) => s.replace(/~~~/g, F);

export const TURNS = [
  {
    user: 'Compare Postgres, MongoDB and SQLite for my notes app. I need semantic search over about 200k notes.',
    reply: T(`For about 200k notes with semantic search, **Postgres with pgvector** is the safest fit: notes, metadata and vectors live in one database, and 200k vectors is a small load for it.

~~~compare
title: Database for a notes app with semantic search
pick: Postgres
criteria: Vector search, Hosting, Ops effort, Best for
Postgres | pgvector extension | Self-host or managed | Medium | One store for notes and vectors
MongoDB | Atlas Vector Search | Atlas | Low on Atlas | Document-shaped notes
SQLite | sqlite-vec extension | One local file | Lowest | Single-user or offline apps
~~~

SQLite is fine if the app stays single-user. MongoDB makes sense if you already run Atlas.

~~~choices
question: Which one should I set up?
- Postgres + pgvector | One database for notes and vectors
- MongoDB Atlas | Managed, vector search built in
- SQLite + sqlite-vec | Local file, no server
~~~`)
  },
  {
    user: 'I ran a load test on the Postgres setup. Results are in loadtest.csv. How does search hold up?',
    reply: T(`Search holds up well until about 200 concurrent users. Vector search stays under 120 ms at p95 up to that point, then climbs quickly.

~~~stats
title: loadtest.csv, 6 runs
p95 at 200 users: 118 ms | vector search
Peak throughput: 1,940 q/s | HNSW index
Errors: 0 | of 41,200 queries
Index build: 3 min 12 s | 200k vectors
~~~

~~~chart line
title: p95 latency by concurrent users
unit: ms
users, keyword, vector
25, 18, 34
50, 21, 41
100, 26, 63
200, 39, 118
400, 71, 236
800, 140, 512
~~~

The HNSW index is what keeps throughput up. Without an index, every vector query scans all rows.

~~~chart bar
title: Throughput by index type
unit: q/s
index, keyword, vector
None, 2100, 85
IVFFlat, 2080, 1310
HNSW, 2050, 1940
~~~`)
  },
  {
    user: 'Good. Plan the move from SQLite and set it up.',
    reply: T(`Here is a plan that keeps the app running during the move. Check the settings and I'll prepare the config.

~~~timeline
title: Move from SQLite to Postgres
Mon | Add Postgres and pgvector to docker-compose | done
Mon | Write the migration script | done
Tue | Copy notes and build embeddings | now
Tue | Build the HNSW index |
Wed | Run both databases side by side |
Thu | Switch reads to Postgres |
Thu | Remove SQLite |
~~~

~~~form
title: Database settings
description: Used for the docker-compose service and the app config.
Database name: text = notes, required
Postgres version: select [16, 17] = 17
Embedding size: number = 768, required
Index: radio [HNSW, IVFFlat] = HNSW
Keep SQLite as backup: checkbox = true
Notes: textarea
submit: Prepare config
~~~`)
  },
  {
    user: 'Extra chart types (not in the demo): storage split and daily signups.',
    reply: T(`~~~chart pie
title: Storage by table
unit: MB
table, MB
notes, 420
embeddings, 610
tags, 12
attachments, 180
~~~

~~~chart area
title: Daily signups, last two weeks
day, signups, activated
Mon 1, 12, 8
Tue 2, 18, 11
Wed 3, 9, 7
Thu 4, 22, 15
Fri 5, 30, 19
Sat 6, 14, 10
Sun 7, 11, 6
Mon 8, 25, 18
Tue 9, 28, 21
Wed 10, 19, 14
Thu 11, 33, 25
Fri 12, 41, 29
Sat 13, 17, 12
Sun 14, 13, 9
~~~`)
  },
  {
    user: 'Plan 3 days in Kyoto in late March for two people, around 1200 USD without flights.',
    reply: T(`Late March is cherry blossom season, so book early. Here is a plan that keeps walking reasonable and leaves evenings free.

~~~ui
label: Itinerary
title: Kyoto in 3 days, late March
grid 3
  metric Budget | 1200 USD | flights excluded
  metric Hotels | 2 nights + 1 | 140 USD a night
  metric Walking | 9 km | per day
tabs
  tab Day 1
    list
      item Fushimi Inari | go before 8am to beat the crowds | done
      item Nishiki Market | lunch, street food
      item Gion | evening walk, Hanamikoji street | now
  tab Day 2
    text Arashiyama bamboo grove first thing, then the **monkey park** and Tenryu-ji.
    progress Day 2 bookings | 2 | 3
  tab Day 3
    section Morning | 9-12
      text Kinkaku-ji and Ryoan-ji, 15 minutes apart by bus.
    section Afternoon
      text Philosopher's Path while the blossoms are out.
section Costs | for two
  table
    Item | Per day | Total
    Hotel | 140 | 420
    Food | 90 | 270
    Transit | 25 | 75
  kv
    Best month: late March to early April
    Currency: JPY, cards widely taken
    Transit pass: [ICOCA card](https://www.jr-odekake.net/icoca/)
callout Hotels near Gion fill up 2 weeks ahead in blossom season. | warn
details Packing list
  list
    - Light rain jacket
    - Comfortable walking shoes
    - Cash for small temples
row
  button Make it cheaper -> reply: Cut the budget to 800 USD
  button Add a day -> reply: Add a fourth day with a day trip to Nara
  button Book hotels | primary
  link Kyoto guide | https://www.japan.travel/en/destinations/kansai/kyoto/
~~~

Want me to switch any day around?`)
  },
  {
    user: 'Set up a weekly workout tracker for me.',
    reply: T(`Here's a starting point. Fill in your details and I'll build the full plan.

~~~ui
label: Workout plan
title: Weekly tracker
grid 4
  metric Sessions | 3 of 4 | this week
  metric Minutes | 145 | goal 180
  metric Streak | 6 weeks
  metric Rest days | 2
progress Weekly goal | 145 | 180
chart bar | Minutes per day | min
  day, minutes
  Mon, 40
  Tue, 0
  Wed, 55
  Thu, 0
  Fri, 50
section Your details
  input Goal: select [Strength, Endurance, Mobility] = Strength, required
  input Days per week: number = 4
  input Injuries or limits: textarea
  input Equipment at home: checkbox [Dumbbells, Bands, Pull-up bar]
  submit Build my plan
~~~`)
  }
];
