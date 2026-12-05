// Shared SVG parts for Aryama's own charts: they follow ChartView's look (mono
// ticks, --line grid, --c1…--c5 with hatching, dash patterns) so every chart
// reads as one family.
import { fmt } from '../blocks/format';
import { labelEvery } from './scale';
import { monoWidth, shortLabel, tickStyle } from './style';

// Diagonal hatching over a series colour; `fill` per index (index 0 is never used).
export function Patterns({ id, fills, mono }) {
  return (
    <defs>
      {fills.map((fill, index) => index > 0 && (
        <pattern key={index} id={`${id}-${index}`} width="6" height="6" patternUnits="userSpaceOnUse"
          patternTransform={`rotate(${index % 2 ? 45 : -45})`}>
          <rect width="6" height="6" fill={fill} />
          <path d={mono && index % 3 === 0 ? 'M0 0L6 6 M6 0L0 6' : 'M0 0H6'}
            stroke="var(--surface)" strokeWidth={index % 2 ? 2 : 1} strokeOpacity="0.65" />
        </pattern>
      ))}
    </defs>
  );
}

// One hatch pattern over any fill, for marks that need to read differently
// without a new colour (waterfall decreases).
export function Hatch({ id, fill }) {
  return (
    <pattern id={id} width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
      <rect width="6" height="6" fill={fill} />
      <path d="M0 0H6" stroke="var(--surface)" strokeWidth="2" strokeOpacity="0.7" />
    </pattern>
  );
}

// Horizontal grid lines with tick labels on the left (or right with `side`).
export function ValueAxis({ ticks, y, x0, x1, side = 'left', scale = 1, format = fmt, grid = true }) {
  const style = tickStyle(scale);
  return (
    <g data-axis={side === 'left' ? 'y' : 'y2'}>
      {ticks.map((t) => (
        <g key={t}>
          {grid ? <line x1={x0} x2={x1} y1={y(t)} y2={y(t)} stroke={t === 0 ? 'var(--line-strong)' : 'var(--line)'} /> : null}
          <text {...style} data-tick="" x={side === 'left' ? x0 - 6 : x1 + 6} y={y(t)} dy="0.32em"
            textAnchor={side === 'left' ? 'end' : 'start'}>{format(t)}</text>
        </g>
      ))}
    </g>
  );
}

// Tick labels under a numeric x axis.
export function NumberAxisX({ ticks, x, y0, y1, scale = 1, format = fmt }) {
  const style = tickStyle(scale);
  return (
    <g data-axis="x">
      {ticks.map((t) => (
        <g key={t}>
          <line x1={x(t)} x2={x(t)} y1={y0} y2={y1} stroke="var(--line)" />
          <text {...style} data-tick="" x={x(t)} y={y1 + 14 * scale} textAnchor="middle">{format(t)}</text>
        </g>
      ))}
    </g>
  );
}

// Category labels under slots: wrapped onto two lines when they fit that way,
// otherwise thinned so they never collide. `wrapped` comes from wrapLabels.
export function CategoryAxis({ labels, slots, y, x0, x1, scale = 1, wrapped = null }) {
  const style = tickStyle(scale);
  if (wrapped) {
    return (
      <g data-axis="x">
        <line x1={x0} x2={x1} y1={y} y2={y} stroke="var(--line)" />
        {wrapped.map((lines, i) => (
          <text key={i} {...style} data-tick="" x={slots.center(i)} y={y + 14 * scale} textAnchor="middle">
            {lines.map((line, k) => <tspan key={k} x={slots.center(i)} dy={k ? 13 * scale : 0}>{line}</tspan>)}
          </text>
        ))}
      </g>
    );
  }
  const longest = Math.min(24, Math.max(1, ...labels.map((l) => String(l).length)));
  const every = labelEvery(labels.length, slots.step, monoWidth('x'.repeat(longest), scale) + 10);
  return (
    <g data-axis="x">
      <line x1={x0} x2={x1} y1={y} y2={y} stroke="var(--line)" />
      {labels.map((label, i) => (i % every === 0 ? (
        <text key={i} {...style} data-tick="" x={slots.center(i)} y={y + 14 * scale} textAnchor="middle">
          {shortLabel(label, every > 1 ? longest : Math.max(4, Math.floor(slots.step / (6.7 * scale))))}
        </text>
      ) : null))}
    </g>
  );
}

// Shaded y range with dashed edges and its label, under the marks.
export function BandArea({ band, y, x0, x1, scale = 1, showLabel = true }) {
  if (!band) return null;
  const top = y(band.to);
  const bottom = y(band.from);
  return (
    <g data-mark="band">
      <rect x={x0} y={Math.min(top, bottom)} width={Math.max(0, x1 - x0)} height={Math.abs(bottom - top)}
        fill="var(--ink)" fillOpacity="0.06" />
      <line x1={x0} x2={x1} y1={top} y2={top} stroke="var(--line-strong)" strokeDasharray="3 3" />
      <line x1={x0} x2={x1} y1={bottom} y2={bottom} stroke="var(--line-strong)" strokeDasharray="3 3" />
      {band.label && showLabel ? <text {...tickStyle(scale)} x={x0 + 4} y={Math.min(top, bottom) + 12 * scale}>{band.label}</text> : null}
    </g>
  );
}

// The chart's <svg>: one focus stop, arrow keys move the selection, Escape clears.
export function ChartSvg({ svgRef, width, height, title, count, onKey, children, ...rest }) {
  return (
    <svg ref={svgRef} xmlns="http://www.w3.org/2000/svg" width={width} height={height} viewBox={`0 0 ${width} ${height}`}
      role="img" tabIndex={0} aria-label={title || 'chart'} className="block max-w-full overflow-visible outline-none focus-visible:outline-1 focus-visible:outline-accent"
      onKeyDown={(event) => count && onKey(event)} {...rest}>
      {title ? <title>{title}</title> : null}
      {children}
    </svg>
  );
}

export function Readout({ children }) {
  return children ? <p data-testid="chart-readout" aria-live="polite" className="mt-1 text-caption text-muted">{children}</p> : null;
}

// Legend entries: {name, kind: 'bar' | 'line' | 'point' | 'band', fill, stroke, dash, shape}.
export function Legend({ items }) {
  if (!items.length) return null;
  return (
    <ul aria-label="Chart series" className="flex flex-wrap gap-x-4 gap-y-1 text-caption text-muted">
      {items.map((item, i) => (
        <li key={i} className="inline-flex items-center gap-1.5">
          <svg width="18" height="10" aria-hidden="true">
            {item.kind === 'line'
              ? <line x1="0" y1="5" x2="18" y2="5" stroke={item.stroke} strokeWidth="3" strokeDasharray={item.dash} />
              : item.kind === 'point'
                ? <Marker shape={item.shape} cx={9} cy={5} r={4} fill={item.fill} stroke={item.stroke} />
                : item.kind === 'band'
                  ? <rect x="0" y="1" width="18" height="8" fill="var(--ink)" fillOpacity="0.06" stroke="var(--line-strong)" strokeDasharray="3 3" />
                  : <rect y="1" width="18" height="8" fill={item.fill} />}
          </svg>
          {item.name}
        </li>
      ))}
    </ul>
  );
}

export function Marker({ shape = 'circle', cx, cy, r, ...rest }) {
  if (!Number.isFinite(cx) || !Number.isFinite(cy)) return null;
  switch (shape) {
    case 'square': return <rect x={cx - r * 0.88} y={cy - r * 0.88} width={r * 1.76} height={r * 1.76} {...rest} />;
    case 'triangle': return <path d={`M${cx} ${cy - r * 1.1}L${cx + r} ${cy + r * 0.8}L${cx - r} ${cy + r * 0.8}Z`} {...rest} />;
    case 'diamond': return <path d={`M${cx} ${cy - r * 1.15}L${cx + r * 1.15} ${cy}L${cx} ${cy + r * 1.15}L${cx - r * 1.15} ${cy}Z`} {...rest} />;
    case 'cross': {
      const a = r * 0.38;
      const b = r * 1.05;
      return <path d={`M${cx - a} ${cy - b}H${cx + a}V${cy - a}H${cx + b}V${cy + a}H${cx + a}V${cy + b}H${cx - a}V${cy + a}H${cx - b}V${cy - a}H${cx - a}Z`} {...rest} />;
    }
    default: return <circle cx={cx} cy={cy} r={r} {...rest} />;
  }
}
