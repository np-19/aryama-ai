import { useId, useLayoutEffect, useRef, useState } from 'react';
import { BlockFrame } from '../BlockFrame';
import { DataTable } from './DataTable';
import { fmt } from './format';
import { yScale } from './chartScale';

// ```chart bar|line|area|pie — own SVG, no chart library.
// Series colours are --c1…--c5. Lines also differ by dash, and the third bar
// series is hatched, so series don't depend on colour alone.

const TOP = 12;
const BOTTOM = 30;
const RIGHT = 20;
const CHAR_BASE = 6.7; // approx. width of one 11px IBM Plex Mono character
const DASHES = ['none', '6 4', '1.5 3'];
const LEGEND_LINE = ['solid', 'dashed', 'dotted'];

const colour = (si) => `var(--c${(si % 5) + 1})`;
const sliceColour = (i, count) =>
  count > 5 && i === count - 1 && i % 5 === 0 ? 'var(--c2)' : colour(i);
const shortLabel = (s, max) => (s.length > max ? `${s.slice(0, Math.max(1, max - 1))}…` : s);

function readFontScale() {
  if (typeof window === 'undefined' || typeof getComputedStyle === 'undefined') return 1;
  const raw = getComputedStyle(document.documentElement).getPropertyValue('--fs');
  const parsed = parseFloat(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 1;
}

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

// Single-series non-negative rankings (2–8 categories) read cleaner as full-width horizontal bars.
function useHorizontalBars(type, series, rows) {
  if (type !== 'bar' || series.length !== 1 || rows.length < 2 || rows.length > 8) return false;
  return rows.every((r) => typeof r[1] !== 'number' || r[1] >= 0);
}

function HorizontalBarChart({ columns, rows, width, title, unit, activeIndex, onActiveChange }) {
  const charW = CHAR_BASE * readFontScale();
  const W = Math.max(260, width);
  const labels = rows.map((r) => shortLabel(String(r[0] ?? ''), 24));
  const values = rows.map((r) => (typeof r[1] === 'number' ? r[1] : 0));
  const maxVal = Math.max(...values, 0) || 1;
  const valTexts = values.map((v) => `${fmt(v)}${unit ? ` ${unit}` : ''}`);

  const labelW = Math.min(Math.round(W * 0.36), Math.max(56, Math.ceil(Math.max(...labels.map((s) => s.length), 1) * charW) + 12));
  const valW = Math.max(46, Math.ceil(Math.max(...valTexts.map((s) => s.length), 1) * charW) + 12);
  const trackX = labelW;
  const trackW = Math.max(60, W - labelW - valW);
  const rowH = 30;
  const barH = 14;
  const H = rows.length * rowH + 8;

  return (
    <svg
      width={W}
      height={H}
      viewBox={`0 0 ${W} ${H}`}
      role="img"
      aria-label={title || 'chart'}
      className="block max-w-full"
      onPointerLeave={(e) => {
        if (e.pointerType === 'mouse') onActiveChange(null);
      }}
    >
      {rows.map((r, i) => {
        const y0 = 4 + i * rowH;
        const v = values[i];
        const bw = Math.max(v > 0 ? 2 : 0, (v / maxVal) * trackW);
        const active = activeIndex === i;
        const dimmed = activeIndex !== null && !active;
        return (
          <g
            key={i}
            style={{ opacity: dimmed ? 0.45 : 1, transition: 'opacity 120ms ease' }}
            onPointerEnter={() => onActiveChange(i)}
            onClick={() => onActiveChange(active ? null : i)}
          >
            <rect x={0} y={y0} width={W} height={rowH} fill="transparent" />
            <AxisText x={labelW - 10} y={y0 + rowH / 2 + 4} textAnchor="end">
              {labels[i]}
              {labels[i] !== String(r[0] ?? '') ? <title>{String(r[0])}</title> : null}
            </AxisText>
            <rect
              x={trackX}
              y={y0 + (rowH - barH) / 2}
              width={trackW}
              height={barH}
              rx={1}
              style={{ fill: 'var(--hover)' }}
            />
            <rect
              data-mark="bar"
              x={trackX}
              y={y0 + (rowH - barH) / 2}
              width={bw}
              height={barH}
              rx={1}
              style={{ fill: colour(0) }}
            >
              <title>{`${r[0]} · ${columns[1] || ''}: ${fmt(v)}`}</title>
            </rect>
            <text
              x={W - 2}
              y={y0 + rowH / 2 + 4}
              textAnchor="end"
              className="fill-ink font-mono text-caption tabular-nums"
            >
              {valTexts[i]}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

function XYChart({ type, columns, rows, width, title, uid, activeIndex, onActiveChange }) {
  const charW = CHAR_BASE * readFontScale();
  const series = columns.slice(1);
  const values = rows.flatMap((r) => r.slice(1).filter((v) => typeof v === 'number'));
  const { lo, hi, ticks } = yScale(values, { zero: type !== 'line' });
  const isBar = type === 'bar';
  const H = isBar && rows.length <= 4 ? 176 : 216;
  const L = Math.max(36, Math.ceil(Math.max(...ticks.map((t) => fmt(t).length)) * charW) + 16);
  const W = Math.max(240, width);
  const pw = W - L - RIGHT;
  const ph = H - TOP - BOTTOM;
  const y = (v) => TOP + ph - ((v - lo) / (hi - lo || 1)) * ph;
  const base = y(Math.max(lo, Math.min(0, hi)));
  const n = rows.length;

  // x positions and label thinning: keep every k-th label so they breathe without colliding.
  const slot = isBar ? pw / Math.max(1, n) : n < 2 ? pw : pw / (n - 1);
  const labels = rows.map((r) => shortLabel(String(r[0] ?? ''), 16));
  const labelW = Math.max(...labels.map((s) => s.length), 1) * charW + 18;
  const every = Math.max(1, Math.ceil(labelW / Math.max(1, slot)));
  const showLabel = (i) => i % every === 0;

  const x = isBar
    ? (i) => L + slot * i + slot / 2
    : (i) => L + (n < 2 ? pw / 2 : i * slot);

  const indexFromClientX = (svgEl, clientX) => {
    if (!n) return null;
    const rect = svgEl.getBoundingClientRect();
    if (!rect.width) return null;
    const svgX = ((clientX - rect.left) / rect.width) * W;
    let best = 0;
    let bestDist = Infinity;
    for (let i = 0; i < n; i++) {
      const d = Math.abs(x(i) - svgX);
      if (d < bestDist) {
        bestDist = d;
        best = i;
      }
    }
    return best;
  };

  const patternId = `hatch-${uid}`;
  const marks = [];
  if (isBar) {
    const bw = Math.min(44, (slot * 0.68) / Math.max(1, series.length));
    const gap = Math.min(3, Math.max(1, bw * 0.1));
    rows.forEach((r, i) => {
      const x0 = x(i) - (bw * series.length) / 2;
      const dimmed = activeIndex !== null && activeIndex !== i;
      series.forEach((s, si) => {
        const v = r[si + 1];
        if (typeof v !== 'number') return;
        const top = Math.min(y(v), base);
        const hatched = si === 2;
        marks.push(
          <rect
            key={`${i}-${si}`}
            data-mark="bar"
            x={x0 + si * bw + gap / 2}
            y={top}
            width={Math.max(1, bw - gap)}
            height={Math.max(0, Math.abs(base - y(v)))}
            style={{
              fill: hatched ? `url(#${patternId})` : colour(si),
              stroke: hatched ? 'var(--c3)' : 'none',
              strokeWidth: hatched ? 1 : 0,
              opacity: dimmed ? 0.45 : 1,
              transition: 'opacity 120ms ease'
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
        .map((r, i) => [x(i), r[si + 1], r[0], i])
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
            style={{ fill: `url(#area-${uid}-${si})`, stroke: 'none' }}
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
      if (n <= 10) {
        pts.forEach((p, pi) => {
          const isActive = activeIndex === p[3];
          marks.push(
            <circle
              key={`v${si}-${pi}`}
              cx={p[0]}
              cy={y(p[1])}
              r={isActive ? 3.5 : 2.5}
              style={{
                fill: isActive ? colour(si) : 'var(--canvas)',
                stroke: colour(si),
                strokeWidth: 1.75,
                pointerEvents: 'none'
              }}
            />
          );
        });
      } else if (activeIndex !== null) {
        const activePt = pts.find((p) => p[3] === activeIndex);
        if (activePt) {
          marks.push(
            <circle
              key={`act${si}`}
              cx={activePt[0]}
              cy={y(activePt[1])}
              r={3.5}
              style={{
                fill: colour(si),
                stroke: 'var(--canvas)',
                strokeWidth: 1.5,
                pointerEvents: 'none'
              }}
            />
          );
        }
      }
      pts.forEach((p, pi) =>
        marks.push(
          <circle
            key={`p${si}-${pi}`}
            data-mark="point"
            cx={p[0]}
            cy={y(p[1])}
            r={7}
            style={{ fill: 'transparent' }}
          >
            <title>{`${p[2]} · ${s}: ${fmt(p[1])}`}</title>
          </circle>
        )
      );
      const last = pts.at(-1);
      if (n > 10) {
        marks.push(
          <rect
            key={`m${si}`}
            x={last[0] - 2.5}
            y={y(last[1]) - 2.5}
            width={5}
            height={5}
            style={{ fill: colour(si), pointerEvents: 'none' }}
          />
        );
      }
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
      onPointerMove={(e) => {
        if (e.pointerType !== 'mouse') return;
        onActiveChange(indexFromClientX(e.currentTarget, e.clientX));
      }}
      onPointerLeave={(e) => {
        if (e.pointerType === 'mouse') onActiveChange(null);
      }}
      onClick={(e) => {
        const idx = indexFromClientX(e.currentTarget, e.clientX);
        onActiveChange(activeIndex === idx ? null : idx);
      }}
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
        {type === 'area'
          ? series.map((_, si) => (
              <linearGradient key={si} id={`area-${uid}-${si}`} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" style={{ stopColor: colour(si), stopOpacity: si === 0 ? 0.16 : 0.1 }} />
                <stop offset="100%" style={{ stopColor: colour(si), stopOpacity: 0.01 }} />
              </linearGradient>
            ))
          : null}
      </defs>
      {ticks.map((t) => (
        <g key={t}>
          <line x1={L} x2={W - RIGHT} y1={y(t)} y2={y(t)} style={{ stroke: 'var(--line)', strokeWidth: 1 }} />
          <AxisText x={L - 8} y={y(t) + 4} textAnchor="end">
            {fmt(t)}
          </AxisText>
        </g>
      ))}
      {activeIndex !== null && activeIndex < n && !isBar ? (
        <line
          data-scrub=""
          x1={x(activeIndex)}
          x2={x(activeIndex)}
          y1={TOP}
          y2={H - BOTTOM}
          style={{ stroke: 'var(--line-strong)', strokeWidth: 1, strokeDasharray: '2 3', pointerEvents: 'none' }}
        />
      ) : null}
      {marks}
      <line x1={L} x2={W - RIGHT} y1={base} y2={base} style={{ stroke: 'var(--line-strong)', strokeWidth: 1 }} />
      {rows.map((r, i) => {
        if (!showLabel(i)) return null;
        const xi = x(i);
        const halfW = (labels[i].length * charW) / 2;
        const anchor = xi - halfW < 4 ? 'start' : xi + halfW > W - 4 ? 'end' : 'middle';
        const tx = anchor === 'start' ? Math.max(2, xi) : anchor === 'end' ? Math.min(W - 2, xi) : xi;
        return (
          <g key={i}>
            <line
              x1={xi}
              x2={xi}
              y1={H - BOTTOM}
              y2={H - BOTTOM + 3}
              style={{ stroke: 'var(--line-strong)', strokeWidth: 1 }}
            />
            <AxisText data-xlabel="" x={tx} y={H - 10} textAnchor={anchor}>
              {labels[i]}
              {labels[i] !== String(r[0] ?? '') ? <title>{String(r[0])}</title> : null}
            </AxisText>
          </g>
        );
      })}
    </svg>
  );
}

function donutArcPath(cx, cy, rOut, rIn, a0, a1) {
  const p = (r, a) => [cx + r * Math.sin(a), cy - r * Math.cos(a)];
  const [x0, y0] = p(rOut, a0);
  const [x1, y1] = p(rOut, a1);
  const [x2, y2] = p(rIn, a1);
  const [x3, y3] = p(rIn, a0);
  const large = a1 - a0 > Math.PI ? 1 : 0;
  return `M${x0},${y0} A${rOut},${rOut} 0 ${large} 1 ${x1},${y1} L${x2},${y2} A${rIn},${rIn} 0 ${large} 0 ${x3},${y3} Z`;
}

// Minimum visual arc (~3.7°) so tiny <1% slices stay visible beside the canvas separator.
const MIN_ARC = 0.065;

function sliceAngles(slices, total) {
  const full = Math.PI * 2;
  if (slices.length <= 1 || !total) return slices.map(() => full);
  const raw = slices.map((s) => (s.value / total) * full);
  const minArc = Math.min(MIN_ARC, (full / slices.length) * 0.5);
  let bumped = 0;
  let rest = 0;
  for (const a of raw) {
    if (a < minArc) bumped += minArc;
    else rest += a;
  }
  const scale = rest > 0 ? (full - bumped) / rest : 1;
  return raw.map((a) => (a < minArc ? minArc : a * scale));
}

// Donut: the first value column. Rows with no positive value are left out.
function PieChart({ columns, rows, title, unit, activeIndex, onActiveChange }) {
  const slices = rows
    .map((r) => ({ label: String(r[0] ?? ''), value: r[1] }))
    .filter((s) => typeof s.value === 'number' && s.value > 0);
  const total = slices.reduce((a, s) => a + s.value, 0);
  const angles = sliceAngles(slices, total);
  const size = 168;
  const c = size / 2;
  const rOut = 80;
  const rIn = 52;
  const active = activeIndex !== null ? slices[activeIndex] : null;
  let a = 0;

  return (
    <div className="flex flex-wrap items-center gap-x-8 gap-y-3 py-1">
      <svg
        width={size}
        height={size}
        viewBox={`0 0 ${size} ${size}`}
        role="img"
        aria-label={title || 'chart'}
        className="block shrink-0"
        onPointerLeave={(e) => {
          if (e.pointerType === 'mouse') onActiveChange(null);
        }}
      >
        {slices.length === 1 ? (
          <circle
            data-mark="slice"
            cx={c}
            cy={c}
            r={(rOut + rIn) / 2}
            style={{ fill: 'none', stroke: colour(0), strokeWidth: rOut - rIn }}
          >
            <title>{`${slices[0].label}: ${fmt(slices[0].value)} (100%)`}</title>
          </circle>
        ) : (
          slices.map((s, i) => {
            const a0 = a;
            a += angles[i];
            const dimmed = activeIndex !== null && activeIndex !== i;
            return (
              <path
                key={i}
                data-mark="slice"
                d={donutArcPath(c, c, rOut, rIn, a0, a)}
                style={{
                  fill: sliceColour(i, slices.length),
                  stroke: 'var(--canvas)',
                  strokeWidth: 1.25,
                  opacity: dimmed ? 0.45 : 1,
                  transition: 'opacity 120ms ease',
                  cursor: 'pointer'
                }}
                onPointerEnter={() => onActiveChange(i)}
                onClick={() => onActiveChange(activeIndex === i ? null : i)}
              >
                <title>{`${s.label}: ${fmt(s.value)} (${Math.round((s.value / total) * 100)}%)`}</title>
              </path>
            );
          })
        )}
        <text
          data-testid="donut-total"
          x={c}
          y={c - 2}
          textAnchor="middle"
          className="fill-ink font-mono text-small font-medium tabular-nums"
        >
          {fmt(active ? active.value : total)}
        </text>
        <text
          x={c}
          y={c + 13}
          textAnchor="middle"
          className="fill-muted font-mono text-tiny uppercase tracking-[0.08em]"
        >
          {active ? shortLabel(active.label, 10) : shortLabel(unit || columns[1] || 'total', 10)}
        </text>
      </svg>
      <ul className="m-0 grid w-full max-w-[260px] list-none gap-1.5 p-0 font-mono text-caption text-muted sm:w-auto sm:min-w-[200px]">
        {columns[1] ? (
          <li className="mb-0.5 uppercase tracking-[0.08em]">{columns[1]}</li>
        ) : null}
        {slices.map((s, i) => {
          const dimmed = activeIndex !== null && activeIndex !== i;
          return (
            <li
              key={i}
              style={{ opacity: dimmed ? 0.45 : 1, transition: 'opacity 120ms ease' }}
              className="flex items-baseline gap-2"
              onPointerEnter={() => onActiveChange(i)}
              onPointerLeave={() => onActiveChange(null)}
            >
              <span
                className="inline-block h-2 w-3.5 shrink-0"
                style={{ background: sliceColour(i, slices.length) }}
              />
              <span className="min-w-0 truncate text-ink-soft">{s.label}</span>
              <span className="ml-auto pl-6 tabular-nums">
                {fmt(s.value)} · {Math.round((s.value / total) * 100)}%
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

const Legend = ({ type, series, unit, activeRow }) => {
  if (type === 'pie') return null;
  if (!series.length && !unit && !activeRow) return null;
  return (
    <div className="mt-1.5 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 font-mono text-caption text-muted">
      <div className="flex flex-wrap gap-x-4 gap-y-1">
        {series.map((s, si) => (
          <span key={si}>
            {type === 'bar' ? (
              <span
                className="mr-1.5 inline-block h-2 w-3.5 align-[0px]"
                style={{
                  background:
                    si === 2
                      ? 'repeating-linear-gradient(-45deg, var(--c3) 0 1.5px, transparent 1.5px 4px)'
                      : colour(si),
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
      {activeRow ? (
        <span data-testid="chart-readout" className="text-ink tabular-nums">
          {String(activeRow[0] ?? '')}
          {series.map((s, si) => {
            const v = activeRow[si + 1];
            if (typeof v !== 'number') return null;
            return (
              <span key={si} className="ml-2 text-muted">
                · <span className="text-ink">{s}</span> {fmt(v)}
                {unit ? ` ${unit}` : ''}
              </span>
            );
          })}
        </span>
      ) : null}
    </div>
  );
};

export const ChartView = ({ model }) => {
  const ref = useRef(null);
  const width = useWidth(ref);
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const [activeIndex, setActiveIndex] = useState(null);
  const type = model.type || 'bar';
  const columns = model.columns || [];
  const rows = model.rows || [];
  const series = columns.slice(1);
  const horizontal = useHorizontalBars(type, series, rows);
  const activeRow = activeIndex !== null && activeIndex < rows.length ? rows[activeIndex] : null;

  return (
    <div ref={ref} className="min-w-0">
      {model.subtitle ? <p className="mb-1.5 text-small text-muted">{model.subtitle}</p> : null}
      {type === 'pie' ? (
        <PieChart
          columns={columns}
          rows={rows}
          title={model.title}
          unit={model.unit}
          activeIndex={activeIndex}
          onActiveChange={setActiveIndex}
        />
      ) : horizontal ? (
        <HorizontalBarChart
          columns={columns}
          rows={rows}
          width={width}
          title={model.title}
          unit={model.unit}
          activeIndex={activeIndex}
          onActiveChange={setActiveIndex}
        />
      ) : (
        <XYChart
          type={type}
          columns={columns}
          rows={rows}
          width={width}
          title={model.title}
          uid={uid}
          activeIndex={activeIndex}
          onActiveChange={setActiveIndex}
        />
      )}
      {!horizontal ? (
        <Legend type={type} series={series} unit={model.unit} activeRow={activeRow} />
      ) : null}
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
