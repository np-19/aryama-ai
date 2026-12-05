import { useId, useRef, useState } from 'react';
import {
  Area, AreaChart, Bar, BarChart, CartesianGrid, Label, LabelList, Line, LineChart,
  Pie, PieChart, Rectangle, ReferenceArea, ReferenceLine, Tooltip, XAxis, YAxis, getNiceTickValues
} from 'recharts';
import { describeChart } from '../viz/describe';
import { VizChart } from '../viz/VizChart';
import { VIZ_TYPES } from '../viz/style';
import { readBlockPalette, readFontScale, useThemeKey } from '../theme';
import { fmt } from './format';
import { isPieType, pieSlices } from './chartScale';
import { useWidth } from './useWidth';

const colour = (index) => `var(--c${(index % 5) + 1})`;
const barFill = (id, index, mono) => index > 0 && (mono || index >= 2) ? `url(#${id}-${index})` : colour(index);
const chartValue = (value, unit) => typeof value === 'number' ? `${fmt(value)}${unit ? ` ${unit}` : ''}` : 'Missing';
const DASHES = ['none', '6 4', '1.5 3', '9 3 2 3', '2 2 6 2'];
const axisText = (scale) => ({ fill: 'var(--muted)', fontFamily: 'monospace', fontSize: 11 * scale });
const tooltipStyle = { background: 'var(--panel)', border: '1px solid var(--line)', color: 'var(--ink)' };

function percent(value, total) {
  const part = (value / total) * 100;
  return part > 0 && part < 1 ? '<1%' : `${Math.round(part)}%`;
}

function shortLabel(value) {
  const text = String(value ?? '');
  const characters = Array.from(text);
  return characters.length > 24 ? `${characters.slice(0, 23).join('')}…` : text;
}

function handleChartKey(event, count, onActiveChange) {
  if (!count) return;
  switch (event.key) {
    case 'ArrowRight':
    case 'ArrowDown': onActiveChange((index) => index === null ? 0 : (index + 1) % count); break;
    case 'ArrowLeft':
    case 'ArrowUp': onActiveChange((index) => index === null ? count - 1 : (index + count - 1) % count); break;
    case 'Home': onActiveChange(0); break;
    case 'End': onActiveChange(count - 1); break;
    case 'Escape': onActiveChange(null); return;
    default: return;
  }
  event.preventDefault();
}

function Patterns({ id, colours, mono }) {
  return <defs>{colours.map((fill, index) => index > 0 && (
    <pattern key={index} id={`${id}-${index}`} width="6" height="6" patternUnits="userSpaceOnUse"
      patternTransform={`rotate(${index % 2 ? 45 : -45})`}>
      <rect width="6" height="6" fill={fill} />
      <path d={mono && index % 3 === 0 ? 'M0 0L6 6 M6 0L0 6' : 'M0 0H6'}
        stroke="var(--surface)" strokeWidth={index % 2 ? 2 : 1} strokeOpacity="0.65" />
    </pattern>
  ))}</defs>;
}

function BarMark({ value, x, y, width, height, fill, layout }) {
  if (value == null) return null;
  const horizontal = layout === 'vertical';
  const size = horizontal ? width : height;
  const visible = Math.sign(size || value || 1) * Math.max(2, Math.abs(size));
  return (
    <g data-mark="bar">
      <Rectangle x={x} y={horizontal ? y : y + height - visible}
        width={horizontal ? visible : width} height={horizontal ? height : visible} fill={fill} />
    </g>
  );
}

function Point({ cx, cy, stroke }) {
  return Number.isFinite(cx) && Number.isFinite(cy)
    ? <circle data-mark="point" cx={cx} cy={cy} r="2.5" stroke={stroke} fill="var(--surface)" />
    : null;
}

function CartesianPlot({ model, width, horizontal, svgRef, id, mono, onActiveChange }) {
  const { type = 'bar', title, unit, columns = [], rows = [] } = model;
  const series = columns.slice(1);
  const data = rows.map(([label, ...values]) => ({ label: String(label ?? ''), values }));
  const isBar = type === 'bar';
  const Chart = isBar ? BarChart : type === 'area' ? AreaChart : LineChart;
  const height = horizontal ? 34 * rows.length + 12 : isBar && rows.length <= 4 ? 182 : 216;
  const fontScale = readFontScale();
  const tickText = axisText(fontScale);
  const categoryWidth = Math.round(Math.min(width * 0.38, 134 * fontScale));
  const numberWidth = Math.min(width * 0.27, 62 * fontScale);
  const domain = ([min, max]) => {
    if (!Number.isFinite(min) || !Number.isFinite(max) || (min === 0 && max === 0)) return [0, 1];
    const bounded = type === 'line' && min > 0 && max > min && (max - min) / max < 0.35;
    const limits = bounded ? [min, max] : [Math.min(0, min), Math.max(0, max)];
    const ticks = getNiceTickValues(limits, 5, true);
    return ticks.length && ticks.every(Number.isFinite) ? [ticks[0], ticks.at(-1)] : limits;
  };
  const colours = series.map((_, index) => colour(index));
  const showValues = horizontal || (isBar && width > 300 && rows.length * series.length <= 8);
  const category = {
    type: 'category', dataKey: 'label', tickFormatter: shortLabel, tick: tickText,
    tickLine: false, axisLine: { stroke: 'var(--line)' }, minTickGap: 12
  };
  const numeric = { type: 'number', tick: tickText, tickFormatter: fmt, tickLine: false, axisLine: false, tickCount: 5, domain };

  function selectPoint({ activeTooltipIndex }) {
    if (activeTooltipIndex != null) onActiveChange(Number(activeTooltipIndex));
  }

  return (
    <Chart ref={svgRef} data={data} width={width} height={height} layout={horizontal ? 'vertical' : 'horizontal'}
      role="img" tabIndex={0} aria-label={title || 'chart'} title={title} accessibilityLayer={false}
      margin={{ top: unit ? 23 : 14, right: horizontal ? Math.min(width * 0.26, 86 * fontScale) : 12, bottom: 4, left: 2 }}
      onClick={selectPoint}>
      {isBar ? <Patterns id={id} colours={colours} mono={mono} /> : null}
      <CartesianGrid stroke="var(--line)" vertical={horizontal} horizontal={!horizontal} />
      {horizontal ? <XAxis {...numeric} hide /> : <XAxis {...category} padding={isBar ? undefined : { left: 10, right: 10 }} />}
      {horizontal ? <YAxis {...category} width={categoryWidth} interval={0} /> : <YAxis {...numeric} width={numberWidth} />}
      {horizontal ? null : <ReferenceLine y={0} stroke="var(--line-strong)" />}
      {model.band && !horizontal ? <ReferenceArea y1={model.band.from} y2={model.band.to} ifOverflow="extendDomain"
        fill="var(--ink)" fillOpacity={0.06} stroke="var(--line-strong)" strokeDasharray="3 3"
        label={model.band.label ? { value: model.band.label, position: 'insideTopRight', ...tickText } : undefined} /> : null}
      {unit && !horizontal ? <text {...tickText} data-unit="" x="6" y="12">{unit}</text> : null}
      <Tooltip contentStyle={tooltipStyle} itemStyle={{ color: 'var(--ink)' }} filterNull={false}
        formatter={(value) => chartValue(value, unit)} cursor={{ fill: 'var(--hover)', stroke: 'var(--line-strong)' }} />
      {series.map((name, index) => {
        const dataKey = `values[${index}]`;
        const fill = colours[index];
        const props = { dataKey, name: String(name), isAnimationActive: false };
        if (isBar) {
          return <Bar key={index} {...props} shape={<BarMark />} maxBarSize={42}
            fill={barFill(id, index, mono)}>
            {showValues ? <LabelList {...tickText} fill="var(--ink)" dataKey={dataKey} data-value=""
              position={horizontal ? 'right' : 'top'} formatter={(value) => chartValue(value, horizontal ? unit : '')} /> : null}
          </Bar>;
        }
        const trace = { ...props, stroke: fill, strokeWidth: 2, strokeDasharray: DASHES[index % DASHES.length], connectNulls: false, dot: <Point /> };
        return type === 'area'
          ? <Area key={index} {...trace} fill={fill} fillOpacity={0.14} baseValue={0} />
          : <Line key={index} {...trace} />;
      })}
    </Chart>
  );
}

function PiePlot({ model, slices, width, svgRef, id, mono, activeIndex, onActiveChange }) {
  const { title, unit } = model;
  const donut = model.type === 'donut';
  const total = slices.reduce((sum, slice) => sum + slice.value, 0);
  const size = Math.min(216, width);
  const colours = slices.map(({ other }, index) => other ? 'var(--line-strong)' : colour(index));
  const data = slices.map((slice, index) => ({ ...slice,
    fill: !slice.other && index > 0 && (mono || index >= 5) ? `url(#${id}-${index})` : colours[index]
  }));

  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-6 gap-y-3 py-1">
      <PieChart ref={svgRef} width={size} height={size} role="img" tabIndex={0} aria-label={title || 'chart'} title={title} accessibilityLayer={false}>
        <Patterns id={id} colours={colours} mono={mono} />
        <Pie data={data} nameKey="label" dataKey="value" isAnimationActive={false}
          startAngle={90} endAngle={-270} outerRadius="97%" innerRadius={donut ? '62%' : 0} minAngle={3.7}
          stroke="var(--surface)" onClick={(_, index) => onActiveChange(index)}>
          {donut && slices.length ? <Label position="center" content={
            <text {...axisText(readFontScale())} fill="var(--ink)" textAnchor="middle" x={size / 2} y={size / 2} data-testid="donut-total">
              <tspan fontSize="17" fontWeight="600">{fmt(total)}</tspan>
              <tspan x={size / 2} dy="15">{unit || 'Total'}</tspan>
            </text>
          } /> : null}
        </Pie>
        <Tooltip contentStyle={tooltipStyle} itemStyle={{ color: 'var(--ink)' }}
          formatter={(value) => chartValue(value, unit)} />
      </PieChart>
      <ul className="min-w-0 flex-1 space-y-1 text-caption tabular-nums">
        {slices.map(({ label, value }, index) => (
          <li key={index}>
            <button type="button" aria-pressed={activeIndex === index} onClick={() => onActiveChange(index)}
              className="flex w-full items-baseline gap-2 rounded-bench px-1 text-left text-muted hover:bg-hover aria-pressed:bg-hover aria-pressed:text-ink">
              <svg aria-hidden="true" width="10" height="10" className="shrink-0 self-center">
                <circle cx="5" cy="5" r="4.5" fill={data[index].fill} />
              </svg>
              <span className="min-w-0 flex-1 break-words">{label}</span>
              <span className="shrink-0">{fmt(value)} · {percent(value, total)}</span>
            </button>
          </li>
        ))}
        {!donut && slices.length ? <li className="flex justify-between gap-2 border-t border-line pt-1 text-ink" data-testid="pie-total">
          <span>Total</span><span>{chartValue(total, unit)}</span>
        </li> : null}
      </ul>
    </div>
  );
}

export default function ChartView({ model, svgRef = null }) {
  const ref = useRef(null);
  const width = useWidth(ref);
  const id = `chart-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const [activeIndex, setActiveIndex] = useState(null);
  useThemeKey();
  const mono = readBlockPalette() === 'mono';
  const { type = 'bar', columns = [], rows = [], subtitle, unit } = model;
  const pie = isPieType(type);
  const slices = pie ? pieSlices(rows) : [];
  const series = columns.slice(1);
  const horizontal = type === 'bar' && series.length === 1 && rows.length >= 2 && rows.length <= 8 && rows.every((row) => row[1] >= 0 || row[1] == null);
  const activeRow = rows[activeIndex];
  const activeSlice = slices[activeIndex];
  const select = (index) => setActiveIndex((current) => current === index ? null : index);
  const summary = <p className="sr-only" data-testid="chart-summary">{describeChart(model)}</p>;

  if (VIZ_TYPES.includes(type)) {
    return (
      <div ref={ref} className="min-w-0">
        {subtitle ? <p className="mb-1.5 text-small text-muted">{subtitle}</p> : null}
        <VizChart model={model} width={width} svgRef={svgRef} />
        {summary}
      </div>
    );
  }

  return (
    <div ref={ref} className="min-w-0 [&_.recharts-surface:focus-visible]:outline-1 [&_.recharts-surface:focus-visible]:outline-accent" onKeyDown={(event) => {
      if (event.target.tagName.toLowerCase() === 'svg') handleChartKey(event, pie ? slices.length : rows.length, setActiveIndex);
    }}>
      {subtitle ? <p className="mb-1.5 text-small text-muted">{subtitle}</p> : null}
      {pie
        ? <PiePlot model={model} slices={slices} width={width} svgRef={svgRef} id={id} mono={mono} activeIndex={activeIndex} onActiveChange={select} />
        : <CartesianPlot model={model} width={width} horizontal={horizontal} svgRef={svgRef} id={id} mono={mono} onActiveChange={select} />}
      {!pie && !horizontal && series.length > 1 ? <ul aria-label="Chart series" className="flex flex-wrap gap-x-4 gap-y-1 text-caption text-muted">
        {series.map((name, index) => <li key={index} className="inline-flex items-center gap-1.5">
          <svg width="18" height="8" aria-hidden="true">
            {type === 'bar'
              ? <rect width="18" height="8" fill={barFill(id, index, mono)} />
              : <line x1="0" y1="4" x2="18" y2="4" stroke={colour(index)} strokeWidth="3" strokeDasharray={DASHES[index % DASHES.length]} />}
          </svg>
          {name}
        </li>)}
      </ul> : null}
      {pie ? (activeSlice ? <p data-testid="chart-readout" aria-live="polite" className="mt-1 text-caption text-muted">
        {activeSlice.label} · {chartValue(activeSlice.value, unit)}
      </p> : null) : (activeRow ? <p data-testid="chart-readout" aria-live="polite" className="mt-1 text-caption text-muted">
        {activeRow[0]}{series.map((name, index) => <span key={index}> · {name} {chartValue(activeRow[index + 1], unit)}</span>)}
      </p> : null)}
      {summary}
    </div>
  );
}
