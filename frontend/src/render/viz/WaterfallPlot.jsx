import { fmt } from '../blocks/format';
import { useChartId, useSelection } from './hooks';
import { waterfallSteps } from './layout';
import { CategoryAxis, ChartSvg, Hatch, Legend, Readout, ValueAxis } from './parts';
import { monoWidth, signed, tickStyle, valueText, wrapLabels } from './style';
import { band as bandScale, linear, niceDomain, padded } from './scale';


export default function WaterfallPlot({ model, width, scale, svgRef, mono }) {
  const { title, unit } = model;
  const id = useChartId();
  const steps = waterfallSteps(model);
  const { active, toggle, onKey } = useSelection(steps.length);
  const values = steps.flatMap((s) => [s.from, s.to]);
  // Headroom for the value labels above and below the bars.
  const [lo, hi] = padded(Math.min(...values), Math.max(...values), 0.07);
  const d = niceDomain(Math.min(...values) < 0 ? lo : 0, hi);
  const left = Math.max(...d.ticks.map((t) => monoWidth(fmt(t), scale))) + 12;
  const x1 = width - 12;
  const slots = bandScale(steps.length, [left, x1], 0.3);
  const wrapped = wrapLabels(steps.map((s) => s.label), slots.step, scale);
  const twoLines = wrapped?.some((l) => l.length > 1);
  const height = 236 + (twoLines ? 13 * scale : 0);
  const top = 22;
  const bottom = height - (twoLines ? 39 : 26) * scale;
  const y = linear([d.lo, d.hi], [bottom, top]);
  const style = tickStyle(scale);
  const downFill = mono ? 'var(--ink)' : 'var(--danger)';
  const fillFor = (s) => (s.kind === 'total' ? 'var(--muted)' : s.kind === 'up' ? 'var(--ok)' : s.kind === 'down' ? `url(#${id}-down)` : 'none');
  const showValues = slots.step >= monoWidth('+0000', scale) + 4;
  const activeStep = active === null ? null : steps[active];

  return (
    <>
      <ChartSvg svgRef={svgRef} width={width} height={height} title={title} count={steps.length} onKey={onKey}>
        <defs><Hatch id={`${id}-down`} fill={downFill} /></defs>
        <ValueAxis ticks={d.ticks} y={y} x0={left} x1={x1} scale={scale} />
        {unit ? <text {...style} data-unit="" x="6" y="12">{unit}</text> : null}
        {active !== null ? <rect x={left + slots.step * active} y={top} width={slots.step} height={bottom - top} fill="var(--hover)" /> : null}
        {steps.map((s, i) => {
          const next = steps[i + 1];
          const yTop = y(Math.max(s.from, s.to));
          const h = Math.max(s.kind === 'missing' ? 0 : 2, Math.abs(y(s.from) - y(s.to)));
          return (
            <g key={i} data-mark="bar" data-step={s.kind}>
              {s.kind === 'missing'
                ? <line x1={slots.start(i)} x2={slots.start(i) + slots.width} y1={y(s.to)} y2={y(s.to)} stroke="var(--line-strong)" strokeDasharray="2 2" />
                : <rect x={slots.start(i)} y={s.to >= s.from ? Math.min(yTop, y(s.from) - h) : yTop} width={slots.width} height={h} fill={fillFor(s)}
                  stroke={active === i ? 'var(--ink)' : 'none'} />}
              {next ? <line data-mark="connector" x1={slots.start(i) + slots.width} x2={slots.start(i + 1)} y1={y(s.total)} y2={y(s.total)}
                stroke="var(--line-strong)" strokeDasharray="2 2" /> : null}
              {showValues && s.change !== null ? (
                <text {...style} fill="var(--ink)" data-value="" x={slots.center(i)} textAnchor="middle"
                  y={s.kind === 'down' ? y(s.to) + 12 * scale : y(Math.max(s.from, s.to)) - 4}>
                  {s.kind === 'total' ? fmt(s.change) : signed(s.change)}
                </text>
              ) : null}
            </g>
          );
        })}
        <CategoryAxis labels={steps.map((s) => s.label)} slots={slots} y={bottom} x0={left} x1={x1} scale={scale} wrapped={wrapped} />
        {steps.map((_, i) => (
          <rect key={i} data-hit="" x={left + slots.step * i} y={top} width={slots.step} height={bottom - top} fill="transparent"
            className="cursor-pointer" onClick={() => toggle(i)} />
        ))}
      </ChartSvg>
      <Legend items={[
        { name: 'Increase', kind: 'bar', fill: 'var(--ok)' },
        { name: 'Decrease', kind: 'bar', fill: `url(#${id}-down)` },
        { name: 'Total', kind: 'bar', fill: 'var(--muted)' }
      ]} />
      <Readout>
        {activeStep ? (activeStep.kind === 'total'
          ? `${activeStep.label} · ${valueText(activeStep.total, unit)}`
          : `${activeStep.label} · change ${activeStep.change === null ? 'Missing' : `${signed(activeStep.change)}${unit ? ` ${unit}` : ''}`} · running total ${valueText(activeStep.total, unit)}`) : null}
      </Readout>
    </>
  );
}
