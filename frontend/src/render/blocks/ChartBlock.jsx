import { useId, useRef, useState } from 'react';
import { Download } from 'lucide-react';
import { toast } from 'sonner';
import { BlockFrame } from '../BlockFrame';
import { downloadCsv, downloadPng, downloadSvg } from '../exportImage';
import { readBlockPalette, readFontScale, useThemeKey } from '../theme';
import { DataTable } from './DataTable';
import { fmt } from './format';
import { pieSlices, yScale } from './chartScale';
import { useWidth } from './useWidth';

// ```chart bar|line|area|pie|donut — own SVG, no chart library.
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
const formatPct = (value, total) => {
  if (!total) return '0%';
  const raw = (value / total) * 100;
  return raw > 0 && raw < 1 ? '<1%' : `${Math.round(raw)}%`;
};

function handleChartKeyDown(e, count, activeIndex, onActiveChange) {
  if (!count) return;
  if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
    e.preventDefault();
    onActiveChange(activeIndex === null ? 0 : (activeIndex + 1) % count);
  } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
    e.preventDefault();
    onActiveChange(activeIndex === null ? count - 1 : (activeIndex - 1 + count) % count);
  } else if (e.key === 'Home') {
    e.preventDefault();
    onActiveChange(0);
  } else if (e.key === 'End') {
    e.preventDefault();
    onActiveChange(count - 1);
  } else if (e.key === 'Escape' && activeIndex !== null) {
    e.preventDefault();
    onActiveChange(null);
  }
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

function HorizontalBarChart({ columns, rows, width, title, unit, activeIndex, onActiveChange, svgRef }) {
  const charW = CHAR_BASE * readFontScale();
  const W = Math.max(260, width);
  const labels = rows.map((r) => shortLabel(String(r[0] ?? ''), 24));
  const values = rows.map((r) => r[1]);
  const maxVal = Math.max(...values.filter((v) => typeof v === 'number'), 0) || 1;
  const valTexts = values.map((v) =>
    typeof v === 'number' ? `${fmt(v)}${unit ? ` ${unit}` : ''}` : 'Missing'
  );

  const labelW = Math.min(Math.round(W * 0.36), Math.max(56, Math.ceil(Math.max(...labels.map((s) => s.length), 1) * charW) + 12));
  const valW = Math.max(46, Math.ceil(Math.max(...valTexts.map((s) => s.length), 1) * charW) + 12);
  const trackX = labelW;
  const trackW = Math.max(60, W - labelW - valW);
  const rowH = 30;
  const barH = 14;
  const H = rows.length * rowH + 8;

  return (
    <svg
      ref={svgRef}
      width={W}
      height={H}
      viewBox={`0 0 ${W} ${H}`}
      role="img"
      tabIndex={0}
      aria-label={title || 'chart'}
      className="chart-anim block max-w-full focus-visible:outline-1 focus-visible:outline-accent"
      onKeyDown={(e) => handleChartKeyDown(e, rows.length, activeIndex, onActiveChange)}
      onPointerLeave={(e) => {
        if (e.pointerType === 'mouse') onActiveChange(null);
      }}
    >
      {rows.map((r, i) => {
        const y0 = 4 + i * rowH;
        const v = values[i];
        const hasValue = typeof v === 'number';
        const bw = hasValue ? Math.max(v > 0 ? 2 : 0, (v / maxVal) * trackW) : 0;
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
            {hasValue ? (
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
            ) : null}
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

function contiguousPoints(points) {
  const groups = [];
  for (const point of points) {
    const group = groups.at(-1);
    if (group && group.at(-1)[3] === point[3] - 1) group.push(point);
    else groups.push([point]);
  }
  return groups;
}

function XYChart({ type, columns, rows, width, title, unit, uid, activeIndex, onActiveChange, svgRef }) {
  const charW = CHAR_BASE * readFontScale();
  const series = columns.slice(1);
  const values = rows.flatMap((r) => r.slice(1).filter((v) => typeof v === 'number'));
  const { lo, hi, ticks } = yScale(values, { zero: type !== 'line' });
  const isBar = type === 'bar';
  // The unit sits above the y ticks as an axis caption, so the plot starts lower.
  const T = unit ? 26 : TOP;
  const H = (isBar && rows.length <= 4 ? 176 : 216) + (unit ? 14 : 0);
  const L = Math.max(36, Math.ceil(Math.max(...ticks.map((t) => fmt(t).length)) * charW) + 16);
  const W = Math.max(240, width);
  const pw = W - L - RIGHT;
  const ph = H - T - BOTTOM;
  const y = (v) => T + ph - ((v - lo) / (hi - lo || 1)) * ph;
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
  const valueLabels = [];
  if (isBar) {
    const bw = Math.min(96, (slot * 0.68) / Math.max(1, series.length));
    const gap = Math.min(3, Math.max(1, bw * 0.1));
    // Few bars: print each value on its bar, when the text fits the bar's width.
    const barTexts = rows.flatMap((r) => r.slice(1).filter((v) => typeof v === 'number').map(fmt));
    const showValues =
      barTexts.length <= 12 &&
      Math.max(...barTexts.map((t) => t.length), 1) * charW * 0.9 <= bw + 6;
    rows.forEach((r, i) => {
      const x0 = x(i) - (bw * series.length) / 2;
      const dimmed = activeIndex !== null && activeIndex !== i;
      series.forEach((s, si) => {
        const v = r[si + 1];
        if (typeof v !== 'number') return;
        // A non-zero value never draws thinner than 2px, so it doesn't vanish next to big ones.
        const h = v === 0 ? 0 : Math.max(2, Math.abs(base - y(v)));
        const neg = v < 0;
        const top = neg ? base : base - h;
        const hatched = si === 2;
        const bx = x0 + si * bw + gap / 2;
        if (showValues) {
          valueLabels.push(
            <text
              key={`t${i}-${si}`}
              data-value=""
              x={bx + Math.max(1, bw - gap) / 2}
              y={neg ? top + h + 12 : top - 4}
              textAnchor="middle"
              className="fill-muted font-mono text-tiny tabular-nums"
              style={{ opacity: dimmed ? 0.45 : 1, pointerEvents: 'none' }}
            >
              {fmt(v)}
            </text>
          );
        }
        marks.push(
          <rect
            key={`${i}-${si}`}
            data-mark="bar"
            data-neg={neg ? '' : undefined}
            x={bx}
            y={top}
            width={Math.max(1, bw - gap)}
            height={h}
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
      for (const group of contiguousPoints(pts)) {
        const [first, value, , rowIndex] = group[0];
        const key = `${si}-${rowIndex}`;
        if (group.length === 1) {
          if (n > 10) {
            marks.push(<circle key={`isolated${key}`} cx={first} cy={y(value)} r={2.5} style={{ fill: colour(si) }} />);
          }
          continue;
        }
        const line = group.map(([px, val]) => `${px},${y(val)}`).join(' ');
        if (type === 'area') {
          const last = group.at(-1)[0];
          marks.push(
            <polygon
              key={`a${key}`}
              points={`${first},${base} ${line} ${last},${base}`}
              style={{ fill: colour(si), fillOpacity: si === 0 ? 0.12 : 0.07, stroke: 'none' }}
            />
          );
        }
        marks.push(
          <polyline
            key={`l${key}`}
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
      }
      if (n <= 10) {
        pts.forEach((p, pi) => {
          const isActive = activeIndex === p[3];
          marks.push(
            <circle
              key={`v${si}-${pi}`}
              cx={p[0]}
              cy={y(p[1])}
              r={isActive || n === 1 ? 3.5 : 2.5}
              style={{
                fill: isActive || n === 1 ? colour(si) : 'var(--surface)',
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
                stroke: 'var(--surface)',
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

  const activeRow = activeIndex !== null && activeIndex < n ? rows[activeIndex] : null;
  const tooltipText = activeRow
    ? [
        String(activeRow[0] ?? ''),
        ...series.map((s, si) => {
          const v = activeRow[si + 1];
          return `${s}: ${typeof v === 'number' ? `${fmt(v)}${unit ? ` ${unit}` : ''}` : 'missing'}`;
        })
      ].join(' · ')
    : '';
  const tooltipW = tooltipText ? Math.min(W - L - 8, Math.ceil(tooltipText.length * charW) + 14) : 0;
  const tooltipX =
    activeIndex !== null && activeIndex < n
      ? Math.max(L + 2, Math.min(W - RIGHT - tooltipW, x(activeIndex) - tooltipW / 2))
      : L;

  return (
    <svg
      ref={svgRef}
      width={W}
      height={H}
      viewBox={`0 0 ${W} ${H}`}
      role="img"
      tabIndex={0}
      aria-label={title || 'chart'}
      className="chart-anim block max-w-full touch-pan-y focus-visible:outline-1 focus-visible:outline-accent"
      onKeyDown={(e) => handleChartKeyDown(e, n, activeIndex, onActiveChange)}
      onPointerDown={(e) => {
        if (e.pointerType !== 'mouse') {
          onActiveChange(indexFromClientX(e.currentTarget, e.clientX));
        }
      }}
      onPointerMove={(e) => {
        if (e.pointerType !== 'mouse' && e.buttons === 0 && e.pressure === 0) return;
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
          y1={T}
          y2={H - BOTTOM}
          style={{ stroke: 'var(--line-strong)', strokeWidth: 1, strokeDasharray: '2 3', pointerEvents: 'none' }}
        />
      ) : null}
      {unit ? (
        <AxisText data-unit="" x={L - 8} y={12} textAnchor="end">
          {unit}
        </AxisText>
      ) : null}
      <g data-reveal={isBar ? undefined : ''}>{marks}</g>
      {valueLabels}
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
      {tooltipText ? (
        <g style={{ pointerEvents: 'none' }} aria-hidden="true">
          <rect
            x={tooltipX}
            y={T + 2}
            width={tooltipW}
            height={20}
            rx={2}
            style={{ fill: 'var(--panel)', stroke: 'var(--line-strong)', strokeWidth: 1 }}
          />
          <text
            x={tooltipX + tooltipW / 2}
            y={T + 15}
            textAnchor="middle"
            className="fill-ink font-mono text-tiny tabular-nums"
          >
            {shortLabel(tooltipText, Math.max(8, Math.floor((tooltipW - 10) / Math.max(charW, 4))))}
          </text>
        </g>
      ) : null}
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

// Minimum visual arc (~3.7°) so tiny <1% slices stay visible beside the surface-coloured separator.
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

// Pie (solid) or donut (ring with the total in the middle): the first value
// column. Rows with no positive value are left out.
function PieChart({ columns, rows, title, unit, uid, activeIndex, onActiveChange, svgRef, donut }) {
  const slices = pieSlices(rows);
  const total = slices.reduce((a, s) => a + s.value, 0);
  const angles = sliceAngles(slices, total);
  const size = 216;
  const c = size / 2;
  const rOut = 104;
  const rIn = donut ? 66 : 0;
  const active = activeIndex !== null ? slices[activeIndex] : null;
  const isMono = readBlockPalette() === 'mono';
  // The grouped "Other" slice is plain neutral grey, so it doesn't read as one more category.
  const OTHER = 'var(--line-strong)';
  const swatch = (i) => (slices[i]?.other ? OTHER : sliceColour(i, slices.length));
  const hasSlicePattern = (i) => !slices[i]?.other && (i >= 5 || (isMono && i > 0));
  const sliceFill = (i) => (hasSlicePattern(i) ? `url(#pie-${uid}-${i})` : swatch(i));
  let a = 0;

  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-8 gap-y-3 py-1">
      <svg
        ref={svgRef}
        width={size}
        height={size}
        viewBox={`0 0 ${size} ${size}`}
        role="img"
        tabIndex={0}
        aria-label={title || 'chart'}
        className="chart-anim block shrink-0 focus-visible:outline-1 focus-visible:outline-accent"
        onKeyDown={(e) => handleChartKeyDown(e, slices.length, activeIndex, onActiveChange)}
        onPointerLeave={(e) => {
          if (e.pointerType === 'mouse') onActiveChange(null);
        }}
      >
        <defs>
          {slices.map((_, i) => {
            if (!hasSlicePattern(i)) return null;
            const rot = i % 3 === 1 ? 45 : i % 3 === 2 ? -45 : 0;
            const bg = sliceColour(i, slices.length);
            return (
              <pattern
                key={i}
                id={`pie-${uid}-${i}`}
                patternUnits="userSpaceOnUse"
                width="6"
                height="6"
                patternTransform={`rotate(${rot})`}
              >
                <rect width="6" height="6" style={{ fill: bg }} />
                <line
                  x1="0"
                  y1="0"
                  x2="0"
                  y2="6"
                  style={{ stroke: 'var(--surface)', strokeWidth: i % 2 ? 1.4 : 2, strokeOpacity: 0.55 }}
                />
              </pattern>
            );
          })}
        </defs>
        {slices.length === 1 && !donut ? (
          <circle
            data-mark="slice"
            cx={c}
            cy={c}
            r={rOut}
            style={{ fill: sliceFill(0) }}
          >
            <title>{`${slices[0].label}: ${fmt(slices[0].value)} (100%)`}</title>
          </circle>
        ) : slices.length === 1 ? (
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
                  fill: sliceFill(i),
                  stroke: 'var(--surface)',
                  strokeWidth: 1.25,
                  opacity: dimmed ? 0.45 : 1,
                  transition: 'opacity 120ms ease',
                  cursor: 'pointer'
                }}
                onPointerEnter={() => onActiveChange(i)}
                onClick={() => onActiveChange(activeIndex === i ? null : i)}
              >
                <title>{`${s.label}: ${fmt(s.value)} (${formatPct(s.value, total)})`}</title>
              </path>
            );
          })
        )}
        {donut ? (
          <>
            <text
              data-testid="donut-total"
              x={c}
              y={c}
              textAnchor="middle"
              className="fill-ink font-mono text-aside font-medium tabular-nums"
            >
              {fmt(active ? active.value : total)}
            </text>
            <text
              x={c}
              y={c + 15}
              textAnchor="middle"
              className="fill-muted font-mono text-tiny uppercase tracking-[0.08em]"
            >
              {active ? shortLabel(active.label, 12) : shortLabel(unit || columns[1] || 'total', 12)}
            </text>
          </>
        ) : null}
      </svg>
      <ul className="m-0 grid min-w-0 basis-[200px] flex-1 list-none gap-0 p-0 font-mono text-caption text-muted">
        {columns[1] ? (
          <li className="pb-1 uppercase tracking-[0.08em]">{columns[1]}</li>
        ) : null}
        {slices.map((s, i) => {
          const dimmed = activeIndex !== null && activeIndex !== i;
          return (
            <li
              key={i}
              style={{ opacity: dimmed ? 0.45 : 1, transition: 'opacity 120ms ease' }}
              className="flex items-center gap-3 border-t border-line py-1.5"
              onPointerEnter={() => onActiveChange(i)}
              onPointerLeave={() => onActiveChange(null)}
            >
              <span
                className="inline-block h-2 w-3.5 shrink-0"
                style={{ background: swatch(i) }}
              />
              <span className="min-w-0 flex-1 truncate text-ink-soft sm:w-[9rem] sm:flex-none">
                {s.label}
              </span>
              {/* Share bar: the slice's part of the total, so the row reads at a glance. */}
              <span aria-hidden="true" className="hidden h-1.5 min-w-[48px] flex-1 bg-hover sm:block">
                <span
                  className="block h-full"
                  style={{ width: `${(s.value / total) * 100}%`, background: swatch(i) }}
                />
              </span>
              <span className="ml-auto shrink-0 pl-2 text-right tabular-nums sm:min-w-[8.5rem]">
                {fmt(s.value)} · {formatPct(s.value, total)}
              </span>
            </li>
          );
        })}
        {!donut ? (
          <li data-testid="pie-total" className="flex items-center gap-3 border-t border-line py-1.5">
            <span className="inline-block w-3.5 shrink-0" />
            <span className="uppercase tracking-[0.08em]">Total</span>
            <span className="ml-auto shrink-0 pl-2 text-right text-ink-soft tabular-nums">
              {fmt(total)}
              {unit ? ` ${unit}` : ''}
            </span>
          </li>
        ) : null}
      </ul>
    </div>
  );
}

const isPieType = (type) => type === 'pie' || type === 'donut';

const Legend = ({ type, series, unit, activeRow }) => {
  if (isPieType(type)) return null;
  if (!series.length && !activeRow) return null;
  return (
    <div className="mt-1.5 flex min-h-[1.45em] flex-wrap items-baseline justify-between gap-x-4 gap-y-1 font-mono text-caption text-muted">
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
      </div>
      {activeRow ? (
        <span data-testid="chart-readout" aria-live="polite" className="text-ink tabular-nums">
          {String(activeRow[0] ?? '')}
          {series.map((s, si) => {
            const v = activeRow[si + 1];
            return (
              <span key={si} className="ml-2 text-muted">
                · <span className="text-ink">{s}</span>{' '}
                {typeof v === 'number' ? `${fmt(v)}${unit ? ` ${unit}` : ''}` : 'missing'}
              </span>
            );
          })}
        </span>
      ) : null}
    </div>
  );
};

export const ChartView = ({ model, svgRef = null }) => {
  const ref = useRef(null);
  const width = useWidth(ref);
  useThemeKey();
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
      {isPieType(type) ? (
        <PieChart
          donut={type === 'donut'}
          columns={columns}
          rows={rows}
          title={model.title}
          unit={model.unit}
          uid={uid}
          activeIndex={activeIndex}
          onActiveChange={setActiveIndex}
          svgRef={svgRef}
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
          svgRef={svgRef}
        />
      ) : (
        <XYChart
          type={type}
          columns={columns}
          rows={rows}
          width={width}
          title={model.title}
          unit={model.unit}
          uid={uid}
          activeIndex={activeIndex}
          onActiveChange={setActiveIndex}
          svgRef={svgRef}
        />
      )}
      {!horizontal ? (
        <Legend type={type} series={series} unit={model.unit} activeRow={activeRow} />
      ) : null}
    </div>
  );
};

function readSvgExport(svgEl) {
  if (!svgEl) return null;
  const vb = (svgEl.getAttribute('viewBox') || '').trim().split(/[\s,]+/).map(Number);
  const width = vb.length === 4 && vb[2] > 0 ? vb[2] : Number(svgEl.getAttribute('width')) || 640;
  const height = vb.length === 4 && vb[3] > 0 ? vb[3] : Number(svgEl.getAttribute('height')) || 216;
  return { markup: svgEl.outerHTML, size: { width, height } };
}

export const ChartBlock = ({ model, source, streaming }) => {
  const [view, setView] = useState('chart');
  const [tableSort, setTableSort] = useState(null);
  const svgRef = useRef(null);
  const rows = model.rows || [];
  const columns = model.columns || [];
  const series = Math.max(0, columns.length - 1);
  const pie = isPieType(model.type);
  const sliceCount = pie ? pieSlices(rows).length : 0;
  const pointCount = rows.filter((row) => row.slice(1).some((value) => typeof value === 'number')).length;
  const missingCount = rows.reduce((count, row) => count + row.slice(1).filter((value) => value === null).length, 0);
  const canPlot = pie ? sliceCount > 0 : pointCount > 0;
  const isTable = view === 'table' || !canPlot;
  const warnings = [...new Set(model.warnings)];
  const pieExcludesData = pie && (series > 1 || rows.some(([, value]) => typeof value === 'number' && value <= 0));
  const status = pie
    ? `${sliceCount} ${sliceCount === 1 ? 'slice' : 'slices'}`
    : `${pointCount} ${pointCount === 1 ? 'point' : 'points'} · ${series} series`;

  const actions = rows.length
    ? [
        {
          id: 'csv',
          label: 'Download CSV',
          icon: <Download />,
          onClick: () => downloadCsv(columns, rows, model.title)
        },
        ...(!isTable
          ? [
              {
                id: 'svg',
                label: 'Download SVG',
                icon: <Download />,
                onClick: () => {
                  const exp = readSvgExport(svgRef.current);
                  if (exp) downloadSvg(exp.markup, exp.size, model.title || 'chart');
                }
              },
              {
                id: 'png',
                label: 'Download PNG',
                icon: <Download />,
                onClick: () => {
                  const exp = readSvgExport(svgRef.current);
                  if (exp) {
                    downloadPng(exp.markup, exp.size, model.title || 'chart').catch(() =>
                      toast.error('Could not export PNG.')
                    );
                  }
                }
              }
            ]
          : [])
      ]
    : [];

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
      segmented={
        canPlot
          ? {
              value: view,
              onChange: setView,
              ariaLabel: 'Chart view',
              options: [
                { value: 'chart', label: 'Chart' },
                { value: 'table', label: 'Table' }
              ]
            }
          : undefined
      }
      actions={actions}
    >
      {!streaming && missingCount > 0 ? (
        <p className="mb-2 text-xs text-warning">
          {missingCount} missing {missingCount === 1 ? 'value' : 'values'}. Missing cells are blank in the CSV.
        </p>
      ) : null}
      {!streaming && pieExcludesData ? (
        <p className="mb-2 text-xs text-warning">
          Pie and donut charts show positive values from the first series. All data rows are in the table and CSV.
        </p>
      ) : null}
      {!streaming && warnings.length > 0 ? (
        <details className="mb-2 text-xs text-warning">
          <summary className="cursor-pointer">Chart data warnings ({warnings.length})</summary>
          <ul className="mt-1 list-disc pl-5 break-words">
            {warnings.map((warning) => <li key={warning}>{warning}</li>)}
          </ul>
        </details>
      ) : null}
      {!rows.length ? (
        <p className="py-2 font-mono text-block text-note">No data rows.</p>
      ) : isTable ? (
        <>
          {!canPlot && !streaming ? <p className="mb-2 text-xs text-muted">No values to plot.</p> : null}
          <DataTable columns={columns} rows={rows} missingLabel="Missing" sort={tableSort} onSortChange={setTableSort} />
        </>
      ) : (
        <ChartView model={model} svgRef={svgRef} />
      )}
    </BlockFrame>
  );
};
