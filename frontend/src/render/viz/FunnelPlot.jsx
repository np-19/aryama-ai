import { fmt } from '../blocks/format';
import { useSelection } from './hooks';
import { funnelStages } from './layout';
import { ChartSvg, Readout } from './parts';
import { colour, monoWidth, shortLabel, tickStyle, valueText } from './style';



export default function FunnelPlot({ model, width, scale, svgRef }) {
  const { title, unit } = model;
  const stages = funnelStages(model);
  const { active, toggle, onKey } = useSelection(stages.length);
  const max = Math.max(1e-9, ...stages.map((s) => (typeof s.value === 'number' ? Math.abs(s.value) : 0)));
  const style = tickStyle(scale);
  const narrow = width < 420;
  const labelWidth = narrow ? 0 : Math.min(width * 0.28, Math.max(...stages.map((s) => monoWidth(shortLabel(s.label, 22), scale))) + 12);
  const valueWidth = Math.min(width * 0.3, Math.max(...stages.map((s) => monoWidth(`${fmt(s.value)} · ${s.ofFirst || ''}`, scale))) + 12);
  const rowHeight = (narrow ? 44 : 30) * scale;
  const gap = 10 * scale;
  const x0 = labelWidth;
  const x1 = width - valueWidth;
  const mid = (x0 + x1) / 2;
  const half = (v) => (typeof v === 'number' ? Math.max(1.5, (Math.abs(v) / max) * (x1 - x0) / 2) : 0);
  const height = stages.length * (rowHeight + gap) - gap + 4;
  const activeStage = active === null ? null : stages[active];

  return (
    <>
      <ChartSvg svgRef={svgRef} width={width} height={height} title={title} count={stages.length} onKey={onKey}>
        {stages.map((s, i) => {
          const top = i * (rowHeight + gap) + 2;
          const barTop = narrow ? top + 15 * scale : top;
          const barHeight = narrow ? rowHeight - 15 * scale : rowHeight;
          const w = half(s.value);
          const next = stages[i + 1];
          const nw = next ? half(next.value) : 0;
          return (
            <g key={i} data-mark="stage" className="cursor-pointer" onClick={() => toggle(i)}>
              {active === i ? <rect x="0" y={top - gap / 2} width={width} height={rowHeight + gap} fill="var(--hover)" /> : null}
              {next && w && nw && !narrow ? (
                <path data-mark="connector" d={`M${mid - w} ${barTop + barHeight}L${mid + w} ${barTop + barHeight}L${mid + nw} ${barTop + barHeight + gap + (narrow ? 15 * scale : 0)}L${mid - nw} ${barTop + barHeight + gap + (narrow ? 15 * scale : 0)}Z`}
                  fill={colour(0)} fillOpacity="0.14" />
              ) : null}
              {typeof s.value === 'number'
                ? <rect x={mid - w} y={barTop} width={w * 2} height={barHeight} fill={colour(0)} fillOpacity={1 - Math.min(0.45, i * 0.09)}
                  stroke={active === i ? 'var(--ink)' : 'none'} strokeWidth="1.5" />
                : <line x1={x0} x2={x1} y1={barTop + barHeight / 2} y2={barTop + barHeight / 2} stroke="var(--line-strong)" strokeDasharray="2 2" />}
              <text {...style} fill="var(--ink)" x={narrow ? 0 : labelWidth - 10} y={narrow ? top + 9 * scale : barTop + barHeight / 2} dy={narrow ? 0 : '0.32em'}
                textAnchor={narrow ? 'start' : 'end'}>{shortLabel(s.label, narrow ? 40 : 22)}</text>
              <text {...style} data-value="" x={x1 + 10} y={barTop + barHeight / 2} dy="0.32em">
                <tspan fill="var(--ink)">{typeof s.value === 'number' ? fmt(s.value) : 'Missing'}</tspan>
                {s.ofFirst && i ? <tspan> · {s.ofFirst}</tspan> : null}
              </text>
            </g>
          );
        })}
      </ChartSvg>
      <Readout>
        {activeStage ? [
          activeStage.label,
          valueText(activeStage.value, unit),
          ...(active > 0 && activeStage.ofFirst ? [`${activeStage.ofFirst} of ${stages[0].label}`] : []),
          ...(activeStage.ofPrevious ? [`${activeStage.ofPrevious} of previous stage`] : [])
        ].join(' · ') : null}
      </Readout>
    </>
  );
}
