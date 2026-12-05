import { fmt } from '../blocks/format';
import { useChartId, useSelection } from './hooks';
import { comboLayout } from './layout';
import { BandArea, CategoryAxis, ChartSvg, Legend, Patterns, Readout, ValueAxis } from './parts';
import { colour, DASHES, monoWidth, seriesFill, tickStyle, valueText, wrapLabels } from './style';
import { band as bandScale, linear, niceDomain, overlap } from './scale';


const range = (rows, list) => {
  const vals = rows.flatMap((r) => list.map((s) => r[s.col])).filter((v) => typeof v === 'number');
  return vals.length ? [Math.min(...vals), Math.max(...vals)] : [0, 1];
};

export default function ComboPlot({ model, width, scale, svgRef, mono }) {
  const { title, unit, rightUnit, rows = [], band } = model;
  const id = useChartId();
  const { active, toggle, onKey } = useSelection(rows.length);
  const series = comboLayout(model);
  const leftSeries = series.filter((s) => s.axis === 'left');
  const rightSeries = series.filter((s) => s.axis === 'right');
  const barSeries = series.filter((s) => s.kind === 'bar');
  const hasBarsLeft = leftSeries.some((s) => s.kind === 'bar');
  const hasBarsRight = rightSeries.some((s) => s.kind === 'bar');
  const [l0, l1] = range(rows, leftSeries);
  const [r0, r1] = rightSeries.length ? range(rows, rightSeries) : [0, 1];
  // The band goes on the axis whose values it overlaps more.
  const bandRight = Boolean(band && rightSeries.length && overlap([band.from, band.to], [r0, r1]) > overlap([band.from, band.to], [l0, l1]));
  const withBand = (lo, hi, on) => (band && on ? [Math.min(lo, band.from), Math.max(hi, band.to)] : [lo, hi]);
  const ld = niceDomain(...withBand(l0, l1, !bandRight), { zero: hasBarsLeft || l0 <= 0 || (l1 - l0) / Math.max(Math.abs(l1), 1e-9) > 0.5 });
  const rd = rightSeries.length ? niceDomain(...withBand(r0, r1, bandRight), { zero: hasBarsRight || r0 <= 0 || (r1 - r0) / Math.max(Math.abs(r1), 1e-9) > 0.5, count: ld.ticks.length - 1 }) : null;
  const left = Math.max(...ld.ticks.map((t) => monoWidth(fmt(t), scale))) + 12;
  const rightPad = rd ? Math.max(...rd.ticks.map((t) => monoWidth(fmt(t), scale))) + 12 : 12;
  const x1 = width - rightPad;
  const slots = bandScale(rows.length, [left, x1], barSeries.length ? 0.3 : 0);
  const wrapped = wrapLabels(rows.map((r) => r[0]), slots.step, scale);
  const twoLines = wrapped?.some((l) => l.length > 1);
  const height = 236 + (twoLines ? 13 * scale : 0);
  const top = 22;
  const bottom = height - (twoLines ? 39 : 26) * scale;
  const yl = linear([ld.lo, ld.hi], [bottom, top]);
  const yr = rd ? linear([rd.lo, rd.hi], [bottom, top]) : yl;
  const yOf = (s) => (s.axis === 'right' ? yr : yl);
  const barWidth = barSeries.length ? Math.min(42, slots.width / barSeries.length) : 0;
  const style = tickStyle(scale);
  const fills = series.map((_, i) => colour(i));
  const activeRow = active === null ? null : rows[active];
  const unitFor = (s) => (s.axis === 'right' ? rightUnit : unit);

  return (
    <>
      <ChartSvg svgRef={svgRef} width={width} height={height} title={title} count={rows.length} onKey={onKey}>
        <Patterns id={id} fills={fills} mono={mono} />
        <ValueAxis ticks={ld.ticks} y={yl} x0={left} x1={x1} scale={scale} />
        {rd ? <ValueAxis ticks={rd.ticks} y={yr} x0={left} x1={x1} side="right" grid={false} scale={scale} /> : null}
        {unit ? <text {...style} data-unit="" x="6" y="12">{unit}</text> : null}
        {rd && rightUnit ? <text {...style} data-unit="right" x={width - 6} y="12" textAnchor="end">{rightUnit}</text> : null}
        <BandArea band={band} y={bandRight ? yr : yl} x0={left} x1={x1} scale={scale} showLabel={false} />
        {active !== null ? <rect x={left + slots.step * active} y={top} width={slots.step} height={bottom - top} fill="var(--hover)" /> : null}
        {barSeries.map((s, b) => {
          const y = yOf(s);
          const seriesIndex = series.indexOf(s);
          return (
            <g key={s.name} data-series={s.name}>
              {rows.map((row, i) => {
                const v = row[s.col];
                if (typeof v !== 'number') return null;
                const x = slots.center(i) - (barWidth * barSeries.length) / 2 + barWidth * b;
                const y0 = y(Math.max(Math.min(0, (s.axis === 'right' ? rd : ld).hi), (s.axis === 'right' ? rd : ld).lo));
                const yv = y(v);
                const h = Math.max(2, Math.abs(yv - y0));
                return <rect key={i} data-mark="bar" x={x + 0.5} width={Math.max(1, barWidth - 1)} y={v >= 0 ? Math.min(yv, y0 - h) : y0} height={h}
                  fill={seriesFill(id, seriesIndex, mono)} />;
              })}
            </g>
          );
        })}
        {series.filter((s) => s.kind === 'line').map((s) => {
          const y = yOf(s);
          const seriesIndex = series.indexOf(s);
          // Missing values break the line.
          const runs = [];
          let run = [];
          rows.forEach((row, i) => {
            const v = row[s.col];
            if (typeof v === 'number') run.push([slots.center(i), y(v)]);
            else if (run.length) { runs.push(run); run = []; }
          });
          if (run.length) runs.push(run);
          return (
            <g key={s.name} data-series={s.name}>
              {runs.map((pts, k) => (
                <path key={k} data-mark="line" d={pts.map(([px, py], j) => `${j ? 'L' : 'M'}${px} ${py}`).join('')} fill="none"
                  stroke={colour(seriesIndex)} strokeWidth="2" strokeDasharray={DASHES[seriesIndex % DASHES.length]} strokeLinejoin="round" />
              ))}
              {rows.map((row, i) => typeof row[s.col] === 'number' ? (
                <circle key={i} data-mark="point" cx={slots.center(i)} cy={y(row[s.col])} r={active === i ? 4 : 2.5}
                  stroke={colour(seriesIndex)} strokeWidth="1.5" fill="var(--surface)" />
              ) : null)}
            </g>
          );
        })}
        <CategoryAxis labels={rows.map((r) => r[0])} slots={slots} y={bottom} x0={left} x1={x1} scale={scale} wrapped={wrapped} />
        {rows.map((_, i) => (
          <rect key={i} data-hit="" x={left + slots.step * i} y={top} width={slots.step} height={bottom - top} fill="transparent"
            className="cursor-pointer" onClick={() => toggle(i)} />
        ))}
      </ChartSvg>
      <Legend items={[
        ...series.map((s, i) => s.kind === 'bar'
          ? { name: s.axis === 'right' ? `${s.name} (right)` : s.name, kind: 'bar', fill: seriesFill(id, i, mono) }
          : { name: s.axis === 'right' ? `${s.name} (right)` : s.name, kind: 'line', stroke: colour(i), dash: DASHES[i % DASHES.length] }),
        ...(band ? [{ name: band.label || `${fmt(band.from)}–${fmt(band.to)}`, kind: 'band' }] : [])
      ]} />
      <Readout>
        {activeRow ? <>{activeRow[0]}{series.map((s) => <span key={s.name}> · {s.name} {valueText(activeRow[s.col], unitFor(s))}</span>)}</> : null}
      </Readout>
    </>
  );
}
