import { fmt } from '../blocks/format';
import { useChartId, useSelection } from './hooks';
import { scatterLayout } from './layout';
import { BandArea, ChartSvg, Legend, Marker, NumberAxisX, Readout, ValueAxis } from './parts';
import { axisTitle, colour, monoWidth, SHAPES, shortLabel, tickStyle, valueText } from './style';
import { leastSquares, linear, niceDomain, padded } from './scale';


export default function ScatterPlot({ model, width, scale, svgRef }) {
  const { title, unit, columns = [], band, trend } = model;
  const { xi, yi, si, gi, groups, points } = scatterLayout(model);
  const { active, toggle, onKey } = useSelection(points.length);
  const id = useChartId();
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const xd = niceDomain(...padded(Math.min(...xs), Math.max(...xs), si ? 0.08 : 0.04), { zero: false, count: Math.max(3, Math.floor(width / 110)) });
  const yd = niceDomain(...padded(Math.min(...ys, band ? band.from : Infinity), Math.max(...ys, band ? band.to : -Infinity), si ? 0.1 : 0.05), { zero: false });
  const left = Math.max(...yd.ticks.map((t) => monoWidth(fmt(t), scale))) + 12;
  const height = 236;
  const top = 22;
  const right = 14;
  const bottom = height - 34 * scale;
  const x = linear([xd.lo, xd.hi], [left, width - right]);
  const y = linear([yd.lo, yd.hi], [bottom, top]);
  const sizes = si ? points.map((p) => p.size).filter((s) => typeof s === 'number' && s > 0) : [];
  const maxSize = sizes.length ? Math.max(...sizes) : 0;
  const radius = (p) => (maxSize && typeof p.size === 'number' && p.size > 0 ? 3 + 11 * Math.sqrt(p.size / maxSize) : maxSize ? 3 : 4);
  const groupIndex = (p) => (p.group === null ? 0 : groups.indexOf(p.group));
  const fit = trend ? leastSquares(points.map((p) => [p.x, p.y])) : null;
  const showLabels = points.length <= 12 && width > 360;
  const style = tickStyle(scale);
  const activePoint = active === null ? null : points[active];
  const order = [...points.keys()].sort((a, b) => radius(points[b]) - radius(points[a]));

  return (
    <>
      <ChartSvg svgRef={svgRef} width={width} height={height} title={title} count={points.length} onKey={onKey}>
        <ValueAxis ticks={yd.ticks} y={y} x0={left} x1={width - right} scale={scale} />
        <NumberAxisX ticks={xd.ticks} x={x} y0={top} y1={bottom} scale={scale} />
        <line x1={left} x2={width - right} y1={bottom} y2={bottom} stroke="var(--line-strong)" />
        <text {...style} data-unit="" x="6" y="12">{axisTitle(columns[yi], unit)}</text>
        <text {...style} x={width - right} y={height - 4} textAnchor="end">{columns[xi]} →</text>
        <BandArea band={band} y={y} x0={left} x1={width - right} scale={scale} />
        <clipPath id={`${id}-plot`}><rect x={left} y={top} width={Math.max(0, width - right - left)} height={Math.max(0, bottom - top)} /></clipPath>
        {fit ? (
          <line clipPath={`url(#${id}-plot)`} data-mark="trend" x1={x(xd.lo)} x2={x(xd.hi)} y1={y(fit.intercept + fit.slope * xd.lo)} y2={y(fit.intercept + fit.slope * xd.hi)}
            stroke="var(--line-strong)" strokeWidth="1.5" strokeDasharray="6 4" />
        ) : null}
        {order.map((i) => {
          const p = points[i];
          const g = groupIndex(p);
          const on = active === i;
          return (
            <g key={p.index} data-mark="point" onClick={() => toggle(i)} className="cursor-pointer">
              <Marker shape={gi ? SHAPES[g % SHAPES.length] : 'circle'} cx={x(p.x)} cy={y(p.y)} r={radius(p)}
                fill={colour(g)} fillOpacity={maxSize ? 0.55 : 0.85} stroke={on ? 'var(--ink)' : 'var(--surface)'} strokeWidth={on ? 2 : 1} />
            </g>
          );
        })}
        {showLabels ? points.map((p) => (
          <text key={`l${p.index}`} {...style} fill="var(--ink-soft)" x={x(p.x) + radius(p) + 4} y={y(p.y)} dy="0.32em"
            textAnchor={x(p.x) > width - 90 ? 'end' : 'start'} dx={x(p.x) > width - 90 ? -2 * radius(p) - 8 : 0}>{shortLabel(p.label, 16)}</text>
        )) : null}
      </ChartSvg>
      {groups.length > 1 || maxSize || fit ? (
        <Legend items={[
          ...(groups.length > 1 ? groups.map((g, i) => ({ name: g, kind: 'point', shape: SHAPES[i % SHAPES.length], fill: colour(i), stroke: 'var(--surface)' })) : []),
          ...(maxSize ? [{ name: `size = ${columns[si]}`, kind: 'point', shape: 'circle', fill: 'var(--line-strong)', stroke: 'none' }] : []),
          ...(fit ? [{ name: `trend (r = ${fit.r.toFixed(2)})`, kind: 'line', stroke: 'var(--line-strong)', dash: '6 4' }] : [])
        ]} />
      ) : null}
      <Readout>
        {activePoint ? [
          activePoint.label,
          `${columns[xi]} ${fmt(activePoint.x)}`,
          `${columns[yi]} ${valueText(activePoint.y, unit)}`,
          ...(si ? [`${columns[si]} ${valueText(activePoint.size)}`] : []),
          ...(gi ? [`${columns[gi]} ${activePoint.group}`] : [])
        ].filter(Boolean).join(' · ') : null}
      </Readout>
    </>
  );
}
