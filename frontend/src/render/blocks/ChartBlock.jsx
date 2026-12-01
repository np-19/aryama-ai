import { useId, useLayoutEffect, useRef, useState } from 'react';
import { BlockFrame } from '../BlockFrame';
import { DataTable } from './DataTable';
import { fmt } from './format';
import { yScale } from './chartScale';

// ```chart bar|line|area|pie — own SVG, no chart library. Ported from chartSVG in
// docs/demos/render-styles-demo.html, plus area, pie and negative values.
// Series colours are --c1…--c3 (then c4, c5). Lines also differ by dash, and the
// third bar series is hatched, so series don't depend on colour alone.

const H = 250;
const TOP = 10;
const BOTTOM = 30;
const RIGHT = 14;
const CHAR = 6.7; // approx. width of one 11px IBM Plex Mono character
const DASHES = ['none', '6 4', '1.5 3'];
const LEGEND_LINE = ['solid', 'dashed', 'dotted'];

const colour = (si) => `var(--c${(si % 5) + 1})`;
const shortLabel = (s, max) => (s.length > max ? `${s.slice(0, Math.max(1, max - 1))}…` : s);

// Width of the element, following its column. jsdom has no ResizeObserver: 640.
function useWidth(ref, fallback = 640) {
  const [width, setWidth] = useState(fallback);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    const update = () => {
      const w = Math.round(el.getBoundingClientRect().width);
      if (w > 0) setWidth(w);
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return width;
}

const AxisText = ({ children, ...props }) => (
  <text className="fill-muted font-mono text-caption" {...props}>
    {children}
  </text>
);

function XYChart({ type, columns, rows, width, title, patternId }) {
  const series = columns.slice(1);
  const values = rows.flatMap((r) => r.slice(1).filter((v) => typeof v === 'number'));
  const { lo, hi, ticks } = yScale(values);
  const L = Math.max(36, Math.ceil(Math.max(...ticks.map((t) => fmt(t).length)) * CHAR) + 14);
  const W = Math.max(240, width);
  const pw = W - L - RIGHT;
  const ph = H - TOP - BOTTOM;
  const y = (v) => TOP + ph - ((v - lo) / (hi - lo || 1)) * ph;
  const base = y(Math.max(lo, Math.min(0, hi)));
  const n = rows.length;

  // x positions and label thinning: keep every k-th label so they don't collide.
  const isBar = type === 'bar';
  const slot = isBar ? pw / Math.max(1, n) : n < 2 ? pw : (pw - 20) / (n - 1);
  const labels = rows.map((r) => shortLabel(String(r[0] ?? ''), 16));
  const labelW = Math.max(...labels.map((s) => s.length), 1) * CHAR + 10;
  const every = Math.max(1, Math.ceil(labelW / Math.max(1, slot)));
  const showLabel = (i) => i % every === 0;

  const x = isBar
    ? (i) => L + slot * i + slot / 2
    : (i) => L + 10 + (n < 2 ? pw / 2 - 10 : i * slot);

  const marks = [];
  if (isBar) {
    const bw = Math.min(30, (slot * 0.7) / Math.max(1, series.length));
    rows.forEach((r, i) => {
      const x0 = x(i) - (bw * series.length) / 2;
      series.forEach((s, si) => {
        const v = r[si + 1];
        if (typeof v !== 'number') return;
        const top = Math.min(y(v), base);
        const hatched = si === 2;
        marks.push(
          <rect
            key={`${i}-${si}`}
            data-mark="bar"
            x={x0 + si * bw + 1}
            y={top}
            width={Math.max(1, bw - 2)}
            height={Math.max(0, Math.abs(base - y(v)))}
            style={{
              fill: hatched ? `url(#${patternId})` : colour(si),
              stroke: hatched ? 'var(--c3)' : 'none',
              strokeWidth: hatched ? 1 : 0
            }}
          >
            <title>{`${r[0]} · ${s}: ${fmt(v)}`}</title>
          </rect>
        );
      });
    });
  } else {
    series.forEach((s, si) => {
      const pts = rows
        .map((r, i) => [x(i), r[si + 1], r[0]])
        .filter((p) => typeof p[1] === 'number');
      if (!pts.length) return;
      const line = pts.map((p) => `${p[0]},${y(p[1])}`).join(' ');
      if (type === 'area') {
        const first = pts[0][0];
        const last = pts.at(-1)[0];
        marks.push(
          <polygon
            key={`a${si}`}
            points={`${first},${base} ${line} ${last},${base}`}
            style={{ fill: colour(si), fillOpacity: 0.12, stroke: 'none' }}
          />
        );
      }
      marks.push(
        <polyline
          key={`l${si}`}
          data-series={s}
          fill="none"
          points={line}
          style={{
            stroke: colour(si),
            strokeWidth: 1.75,
            strokeDasharray: DASHES[si % 3],
            strokeLinejoin: 'round'
          }}
        />
      );
      pts.forEach((p, pi) =>
        marks.push(
          <circle
            key={`p${si}-${pi}`}
            data-mark="point"
            cx={p[0]}
            cy={y(p[1])}
            r={6}
            style={{ fill: 'transparent' }}
          >
            <title>{`${p[2]} · ${s}: ${fmt(p[1])}`}</title>
          </circle>
        )
      );
      const last = pts.at(-1);
      marks.push(
        <rect
          key={`m${si}`}
          x={last[0] - 3}
          y={y(last[1]) - 3}
          width={6}
          height={6}
          style={{ fill: colour(si), pointerEvents: 'none' }}
        />
      );
    });
  }

  return (
    <svg
      width={W}
      height={H}
      viewBox={`0 0 ${W} ${H}`}
      role="img"
      aria-label={title || 'chart'}
      className="block max-w-full"
    >
      <defs>
        <pattern
          id={patternId}
          patternUnits="userSpaceOnUse"
          width="5"
          height="5"
          patternTransform="rotate(45)"
        >
          <rect width="5" height="5" style={{ fill: 'transparent' }} />
          <line x1="0" y1="0" x2="0" y2="5" style={{ stroke: 'var(--c3)', strokeWidth: 1.6 }} />
        </pattern>
      </defs>
      {ticks.map((t) => (
        <g key={t}>
          <line x1={L} x2={W - RIGHT} y1={y(t)} y2={y(t)} style={{ stroke: 'var(--line)', strokeWidth: 1 }} />
          <AxisText x={L - 8} y={y(t) + 4} textAnchor="end">
            {fmt(t)}
          </AxisText>
        </g>
      ))}
      {marks}
      <line x1={L} x2={W - RIGHT} y1={base} y2={base} style={{ stroke: 'var(--line-strong)', strokeWidth: 1 }} />
      {rows.map((r, i) =>
        showLabel(i) ? (
          <AxisText key={i} data-xlabel="" x={x(i)} y={H - 10} textAnchor="middle">
            {labels[i]}
            {labels[i] !== String(r[0] ?? '') ? <title>{String(r[0])}</title> : null}
          </AxisText>
        ) : null
      )}
    </svg>
  );
}

function arcPath(cx, cy, r, a0, a1) {
  const p = (a) => [cx + r * Math.sin(a), cy - r * Math.cos(a)];
  const [x0, y0] = p(a0);
  const [x1, y1] = p(a1);
  const large = a1 - a0 > Math.PI ? 1 : 0;
  return `M${cx},${cy} L${x0},${y0} A${r},${r} 0 ${large} 1 ${x1},${y1} Z`;
}

// Pie: the first value column. Rows with no positive value are left out.
function PieChart({ columns, rows, title }) {
  const slices = rows
    .map((r) => ({ label: String(r[0] ?? ''), value: r[1] }))
    .filter((s) => typeof s.value === 'number' && s.value > 0);
  const total = slices.reduce((a, s) => a + s.value, 0);
  const size = 200;
  const c = size / 2;
  const r = c - 2;
  let a = 0;

  return (
    <div className="flex flex-wrap items-center gap-x-8 gap-y-3">
      <svg
        width={size}
        height={size}
        viewBox={`0 0 ${size} ${size}`}
        role="img"
        aria-label={title || 'chart'}
        className="block shrink-0"
      >
        {slices.length === 1 ? (
          <circle data-mark="slice" cx={c} cy={c} r={r} style={{ fill: colour(0) }}>
            <title>{`${slices[0].label}: ${fmt(slices[0].value)} (100%)`}</title>
          </circle>
        ) : (
          slices.map((s, i) => {
            const a0 = a;
            a += (s.value / total) * Math.PI * 2;
            return (
              <path
                key={i}
                data-mark="slice"
                d={arcPath(c, c, r, a0, a)}
                style={{ fill: colour(i), stroke: 'var(--canvas)', strokeWidth: 1.5 }}
              >
                <title>{`${s.label}: ${fmt(s.value)} (${Math.round((s.value / total) * 100)}%)`}</title>
              </path>
            );
          })
        )}
      </svg>
      <ul className="m-0 grid min-w-0 list-none gap-1 p-0 font-mono text-caption text-muted">
        {columns[1] ? (
          <li className="mb-0.5 uppercase tracking-[0.08em]">{columns[1]}</li>
        ) : null}
        {slices.map((s, i) => (
          <li key={i} className="flex items-baseline gap-2">
            <span className="inline-block h-2 w-3.5 shrink-0" style={{ background: colour(i) }} />
            <span className="min-w-0 truncate text-ink-soft">{s.label}</span>
            <span className="ml-auto pl-3 tabular-nums">
              {fmt(s.value)} · {Math.round((s.value / total) * 100)}%
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

const Legend = ({ type, series, unit }) => {
  if (type === 'pie') return unit && unit !== series[0] ? <Unit unit={unit} /> : null;
  if (!series.length && !unit) return null;
  return (
    <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1 font-mono text-caption text-muted">
      {series.map((s, si) => (
        <span key={si}>
          {type === 'bar' ? (
            <span
              className="mr-1.5 inline-block h-2 w-3.5 align-[0px]"
              style={{
                background: si === 2 ? 'transparent' : colour(si),
                border: `1px solid ${colour(si)}`
              }}
            />
          ) : (
            <span
              className="mr-1.5 inline-block h-0 w-[18px] border-t-2 align-[3px]"
              style={{ borderTopStyle: LEGEND_LINE[si % 3], borderTopColor: colour(si) }}
            />
          )}
          {s}
        </span>
      ))}
      {unit ? <span>unit: {unit}</span> : null}
    </div>
  );
};

const Unit = ({ unit }) => (
  <div className="mt-1.5 font-mono text-caption text-muted">unit: {unit}</div>
);

export const ChartView = ({ model }) => {
  const ref = useRef(null);
  const width = useWidth(ref);
  const patternId = `hatch${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const type = model.type || 'bar';
  const columns = model.columns || [];
  const rows = model.rows || [];

  return (
    <div ref={ref} className="min-w-0">
      {model.subtitle ? <p className="mb-1.5 text-small text-muted">{model.subtitle}</p> : null}
      {type === 'pie' ? (
        <PieChart columns={columns} rows={rows} title={model.title} />
      ) : (
        <XYChart
          type={type}
          columns={columns}
          rows={rows}
          width={width}
          title={model.title}
          patternId={patternId}
        />
      )}
      <Legend type={type} series={columns.slice(1)} unit={model.unit} />
    </div>
  );
};

export const ChartBlock = ({ model, source, streaming }) => {
  const [view, setView] = useState('chart');
  const rows = model.rows || [];
  const columns = model.columns || [];
  const series = Math.max(0, columns.length - 1);
  const isTable = view === 'table';
  const status =
    model.type === 'pie'
      ? `${rows.length} ${rows.length === 1 ? 'slice' : 'slices'}`
      : `${rows.length} ${rows.length === 1 ? 'point' : 'points'} · ${series} series`;

  return (
    <BlockFrame
      kind="chart"
      expandable
      title={model.title}
      status={rows.length ? status : undefined}
      source={source}
      origin="model"
      streaming={streaming}
      empty={rows.length === 0}
      actions={
        rows.length
          ? [
              {
                id: 'view',
                label: isTable ? 'Chart' : 'Table',
                onClick: () => setView(isTable ? 'chart' : 'table')
              }
            ]
          : []
      }
    >
      {!rows.length ? (
        <p className="py-2 font-mono text-block text-note">No data rows.</p>
      ) : isTable ? (
        <DataTable columns={columns} rows={rows} />
      ) : (
        <ChartView model={model} />
      )}
    </BlockFrame>
  );
};
