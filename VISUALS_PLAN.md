# Visuals plan: ChatGPT-level inline visuals for Aryama

Goal: render inline visuals at least as rich as ChatGPT's "Visual Capabilities Demo" (dashboards, many chart types, interactive explorers, quizzes, games, simulations, maps, rich UI), built in Aryama's own design language. No code has been written for this yet.

## Decisions (do not re-ask)

- **Scope is visuals only.** Image generation and editing, Office files, live data widgets, canvas, deep research and voice are out for now.
- **Write renderers from scratch** (React + SVG) where that gives a better fit than a library. Everything must follow the design language below. Writing it ourselves also avoids the AGENTS.md rule that a new library needs the user's approval first.
- **Keep the `files` block exactly as it is.** The user likes it. New elements (file tree, terminal) copy its look; when the model writes real file contents, the guide keeps sending it to `files`.
- **Keep Recharts for the existing bar, line, area, pie and donut charts** until the new toolkit is proven. Moving them over is a later, optional decision.
- **Long system prompts are fine**, but they must stay byte-identical across turns so the cached prefix keeps working.

## How ChatGPT does it (from a saved copy of its page)

1. **A native component tree.** About 1,700 elements are tagged `data-d-component`: box, row, col, grid, text, title, caption, card, slider, segmented-control, select, radio, checkbox, input, date-picker, carousel, popover, table, math, svg, image, loading-block. Dashboards, calculators, quizzes, flashcards, tic-tac-toe, the confusion matrix and the projectile simulator are all native UI, not iframes.
2. **A hidden logic sandbox ("DIL").** One hidden iframe (`cdn.platform.openai.com/deployments/dil/v15/runner.html`, strict CSP, Web Workers) runs model-written JavaScript for state and event handlers. The page and the sandbox exchange `command`, `event`, `response` and `executionFinished` messages. This is how native UI behaves like a small app.
3. **Full iframe apps only for heavy cases** (K-means, DBSCAN, simulators, pathfinding, sorting, orbits, Game of Life). They load from a separate origin (`*.web-sandbox.oaiusercontent.com`) that allows esm.sh, jsdelivr, cdnjs, the Tailwind CDN and Bunny fonts. A "Generating {title}" placeholder shows while they stream.

Also: Recharts for standard charts, Mermaid for flowcharts, KaTeX for maths, and hidden screen-reader text on every chart (for example "100: HNSW 8 ms, IVF 13 ms…").

Aryama already has layers 1 and 3 (the `ui` and `app` blocks). The biggest gap is layer 2.

## Aryama design language (every new renderer must follow it)

Taken from `frontend/src/index.css`, `render/BlockFrame.jsx`, `render/blocks/ChartView.jsx` and `render/blocks/UiBlock.jsx`:

- **Surfaces:** warm paper colours (`--canvas #f3f3ef`, `--panel`, `--raised`). Flat, no shadows, 1px `--line` borders, `2px` corner radius (`rounded-bench`).
- **Type:** IBM Plex Sans for text, IBM Plex Mono for numbers and axis labels. Small labels are mono, uppercase, letter-spaced 0.08em (the `LABEL` style in UiBlock). Every size scales with `--fs` (`text-caption`, `text-small`, `text-body`, …).
- **Colour:** text and lines stay grey in every palette. Data uses only `--c1…--c5` (mono, soft or rich palette, each with a dark version) plus `--ok`, `--now`, `--warning`, `--danger`. The 6th series and beyond, and every series in the mono palette, get diagonal hatching (`Patterns` in ChartView), never new colours. Lines are told apart by dash patterns (`DASHES`), not just colour.
- **Interaction:** arrow keys, Home, End and Escape move through data points. An `aria-live` readout line under the chart shows the selected values. No hover-only information.
- **Frame:** every block sits in `BlockFrame`, which gives title, status, overflow menu, Expand, PNG export (`exportImage.js`), a source view on failure, and a streaming state.
- **Streaming:** rows appear only once complete, and parsers never throw (warnings only). See `parseFences.js`.
- **Checks:** both themes × three palettes, `npm run check:contrast` for every new colour pairing.

## Plan

### 1. Our own chart toolkit (`frontend/src/render/viz/`)

Plain React + SVG, no new dependencies:
- linear, band, time and log scales
- tick generation that picks round numbers
- axes and grid in the existing mono tick style
- legend with patterns and dashes
- the readout line and keyboard navigation
- hidden screen-reader text describing each chart, generated from the parsed rows
- responsive width via `useWidth`, theme changes via `useThemeKey`

Every new visual is built from these parts so they look like one family.

### 2. New `chart` types

Each is a new header word on the `chart` block; the body stays CSV (see `docs/RENDER_FORMAT.md`, kept locally, and `render/formats/chart.js`).

| Type | Body / notes |
|---|---|
| `scatter`, `bubble` | x, y, (size), (group) |
| `radar` | one row per axis, one column per series |
| `combo` | bars plus lines on one chart; `band: 60..80` header for a shaded reference range |
| `waterfall` | label, change. Running totals computed. Increases `--ok`, decreases `--danger`, totals ink |
| `funnel` | stage, count. Percent of the first stage on every step |
| `box` | raw values per group, or min/q1/median/q3/max. Quartiles computed in code |
| `candle` | date, open, high, low, close |
| `heatmap` | matrix CSV, one `--c1` hue from light to dark |
| `calendar` | date, value. GitHub-style grid with streak stats |
| `treemap` | path, value. Squarified layout written by us |
| `sankey` | from, to, value. Own layout: columns by longest path, then a few passes to reduce crossings |
| `gauge`, `ring` | value, max, target |

### 3. Logic for the `ui` block (biggest gap)

`ui` blocks get an optional `logic` section: `state {…}` plus handlers such as `on Next: state.i = (state.i + 1) % cards.length`. Element text can use `{state.x}`.

It runs in one shared Web Worker created from a blob: no network, no DOM, a time limit per event. The worker sends back the new state and React redraws the native elements. If the code throws, the frame shows an error state.

This lets flashcards, scored quizzes, tic-tac-toe, the confusion matrix, the projectile simulator and multi-step forms render as native Aryama UI instead of iframes. The existing formula outputs (`render/formats/expr.js`, slider/output) keep working.

### 4. New `ui` elements

carousel, info popover, segmented control, radio group, date picker with countdown output, steps/wizard, flip card, terminal (static output that animates in), file tree (small trees inside a layout only; real files go in `files`), sortable/searchable table (reuse `DataTable`), stat with sparkline, avatar/badge row.

Each is a short line in the `ui` grammar (`render/formats/ui.js`) drawn with existing `components/ui` parts (SegmentedControl, DateField, Floating, Tabs). Terminal and file tree copy the look of `FilesBlock.jsx`.

### 5. `map` block

Bundle low-detail world and country outlines (Natural Earth, public domain, roughly 100–150 KB, loaded only when a map appears). Write our own projection, pan and zoom in SVG.

Rows: `pin | lat,lng | label | note`, `route | A | B | label`, `region | ISO code | value` for country-level shaded maps.

Covers infrastructure maps and country-level routes. Street-level maps would need tiles and a library, so they are out.

### 6. `app` block improvements

- A "Building {title}…" placeholder while the fence is still open.
- Pre-made helper CSS classes inside the iframe (`render/appSandbox.js`) so model-written apps get Aryama's buttons, sliders, cards and mono labels automatically.
- Later, optional: serve the iframe from its own subdomain so storage and ES modules work, and allow esm.sh in the CSP.

### 7. Prompt and checks

Prompt (`backend/app/presentation/guide.py`, tested by `backend/evals/test_render_guide.py` and `frontend/src/render/guideExamples.test.js`):
- Add the new grammar to `RENDER_GUIDE` with one example per type.
- Keep the decision ladder: named chart → ui → ui+logic → app.
- Stronger models get the full catalogue. Small models (Flash Lite, Llama 3.3) get the core plus a `get_render_spec(kind)` tool.
- When the parser reports warnings, send them back so the model can fix the block once.

Checks:
- Unit tests for each layout algorithm (ticks, squarify, sankey, quartiles, projection) and each parser.
- New fixtures in `render/__fixtures__/samples.js` and preview turns in `render/__preview__/turns.js`.
- `npm run shots` baselines in light and dark across all three palettes.
- `npm run check:contrast` for new colour pairings.
- `npm run eval:render` on the target models.
- Existing `files` fixtures and baselines stay in the suite.

## Order

| Step | Work |
|---|---|
| 1 | Toolkit (1) plus scatter, combo with band, waterfall and funnel |
| 2 | Logic for `ui` (3) |
| 3 | Heatmap, calendar, box, candle, radar, gauge |
| 4 | New `ui` elements (4) |
| 5 | Treemap and sankey |
| 6 | Map block (5) |
| 7 | App block improvements (6) |
| 8 | Prompt and eval updates (7) for each step as it lands |

Next action: start step 1.
