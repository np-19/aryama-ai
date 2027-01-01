import { type CSSProperties, useEffect, useId, useMemo, useState } from 'react';
import { getThemeVizTokens } from './bridge';
import { GeneratedIcon } from './GeneratedIcon';
import { getDiagramIconifyUrl } from './diagramIconify';

type Phase = [label: string, nodes: Array<string | [label: string, icon: string]>];
type Handoff = [label: string, kind: 'data' | 'event' | 'control'];

interface ArchitectureFlowProps {
  phases: Phase[];
  handoffs: Handoff[];
  isDark: boolean;
}

interface FlowRamp {
  fill: string;
  stroke: string;
  ink: string;
}

const PHASE_RAMPS: FlowRamp[] = [
  { fill: 'var(--viz-accent-fill)', stroke: 'var(--viz-accent-stroke)', ink: 'var(--viz-accent-ink)' },
  { fill: 'var(--viz-purple-fill)', stroke: 'var(--viz-purple-stroke)', ink: 'var(--viz-purple-ink)' },
  { fill: 'var(--viz-teal-fill)', stroke: 'var(--viz-teal-stroke)', ink: 'var(--viz-teal-ink)' }
];

const margin = 16;
const nodeWidth = 178;
const nodeHeight = 58;
const columnGap = 110;
const rowGap = 44;
const firstRowY = 48;

const KNOWN_FLOW_ICONS = new Set([
  'file', 'code', 'link', 'cpu', 'database', 'server', 'storage', 'cloud',
  'queue', 'warning', 'info', 'check', 'download', 'reset', 'browser', 'user'
]);

function isFlowIconToken(value: unknown): value is string {
  return typeof value === 'string' && (KNOWN_FLOW_ICONS.has(value.trim().toLowerCase()) || value.includes(':'));
}

function normalizePhases(rawPhases: unknown[]): Phase[] {
  const hasFlattened = rawPhases.some((p) => Array.isArray(p) && p.length > 2);
  return rawPhases.map((raw) => {
    if (!Array.isArray(raw) || raw.length === 0) return ['Phase', []];
    const label = String(raw[0] ?? '');
    if (raw.length > 2) {
      const steps = raw.slice(1).filter(Boolean) as Phase[1];
      return [label, steps];
    }
    const second = raw[1];
    if (
      hasFlattened &&
      Array.isArray(second) &&
      second.length === 2 &&
      typeof second[0] === 'string' &&
      isFlowIconToken(second[1])
    ) {
      return [label, [[second[0], second[1]]]];
    }
    return [label, Array.isArray(second) ? second : second ? [String(second)] : []];
  });
}

export function ArchitectureFlow({ phases: rawPhases, handoffs }: ArchitectureFlowProps) {
  const markerId = useId();
  const [themeTick, setThemeTick] = useState(0);

  useEffect(() => {
    const observer = new MutationObserver(() => setThemeTick((t) => t + 1));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => observer.disconnect();
  }, []);

  const tokens = useMemo(() => {
    void themeTick;
    return getThemeVizTokens();
  }, [themeTick]);

  const phases = useMemo(() => normalizePhases(rawPhases), [rawPhases]);

  let firstRow = 0;
  const columns = phases.map(([label, steps], column) => {
    const x = margin + column * (nodeWidth + columnGap);
    const ramp = PHASE_RAMPS[column % PHASE_RAMPS.length];
    const nodes = steps.map((step, index) => {
      const [nodeLabel, icon] = typeof step === 'string' ? [step, undefined] : step;
      const logoUrl = getDiagramIconifyUrl(icon);
      return { label: nodeLabel, icon, logoUrl, x, ramp, y: firstRowY + (firstRow + index) * (nodeHeight + rowGap) };
    });
    firstRow += steps.length - 1;
    return { label, x, ramp, nodes };
  });
  const nodes = columns.flatMap((column) => column.nodes);
  const width = margin * 2 + phases.length * nodeWidth + (phases.length - 1) * columnGap;
  const height = firstRowY + firstRow * (nodeHeight + rowGap) + nodeHeight + margin;
  const validHandoffs = handoffs.length === nodes.length - 1;
  const description = nodes.map((node, index) => {
    const label = validHandoffs ? handoffs[index]?.[0] : '';
    return label ? `${node.label}, then ${label}` : node.label;
  }).join('. ');

  return (
    <div
      className="genui-flow-sheet overflow-x-auto"
      tabIndex={0}
      aria-label="Scrollable architecture flow"
      style={tokens.vars as CSSProperties}
    >
      <svg
        className="mx-auto block h-auto max-w-full text-muted"
        style={{ minWidth: Math.min(width, 640) }}
        viewBox={`0 0 ${width} ${height}`}
        width={width}
        height={height}
        role="img"
        aria-label={columns.map(({ label }) => label).join(' → ')}
        fontFamily="inherit"
      >
        <desc>{description}</desc>
        <defs>
          <marker id={markerId} viewBox="0 0 8 8" refX="8" refY="4" markerWidth="6" markerHeight="6" orient="auto">
            <path d="M0 0 L8 4 L0 8 Z" fill="var(--viz-line)" />
          </marker>
        </defs>
        {columns.map(({ label, x, ramp }, index) => (
          <foreignObject key={index} x={x} y="0" width={nodeWidth} height="38">
            <div className="grid h-full place-items-center text-center text-[13.5px] font-semibold leading-4 [overflow-wrap:anywhere]" style={{ color: ramp.ink }}>
              {label}
            </div>
          </foreignObject>
        ))}
        {nodes.map(({ label, icon, logoUrl, x, y, ramp }, index) => (
          <g key={index}>
            <rect x={x} y={y} width={nodeWidth} height={nodeHeight} rx="10" fill={ramp.fill} stroke={ramp.stroke} strokeWidth="1.25" />
            <foreignObject x={x + 10} y={y} width={nodeWidth - 20} height={nodeHeight}>
              <div className="grid h-full place-items-center text-center text-[13.5px] font-semibold leading-4 [overflow-wrap:anywhere]" style={{ color: ramp.ink }}>
                <span className="inline-flex max-w-full items-center gap-1.5">
                  {logoUrl ? (
                    <img
                      key={logoUrl}
                      src={logoUrl}
                      data-iconify={icon}
                      alt=""
                      aria-hidden="true"
                      referrerPolicy="no-referrer"
                      className="size-[18px] shrink-0 object-contain"
                      onError={(event) => { event.currentTarget.style.visibility = 'hidden'; }}
                    />
                  ) : <GeneratedIcon name={icon} />}
                  <span className="min-w-0">{label}</span>
                </span>
              </div>
            </foreignObject>
          </g>
        ))}
        {nodes.slice(0, -1).map((source, index) => {
          const target = nodes[index + 1];
          const crossesPhase = source.x !== target.x;
          const x1 = source.x + (crossesPhase ? nodeWidth : nodeWidth / 2);
          const y1 = source.y + (crossesPhase ? nodeHeight / 2 : nodeHeight);
          const x2 = target.x + (crossesPhase ? 0 : nodeWidth / 2);
          const y2 = target.y + (crossesPhase ? nodeHeight / 2 : 0);
          const [label, kind] = validHandoffs ? handoffs[index] : ['', 'data'];
          return (
            <g key={index}>
              <line x1={x1} y1={y1} x2={x2} y2={y2} stroke="var(--viz-line)" strokeWidth="1.5"
                strokeDasharray={kind === 'data' ? undefined : '4 3'} markerEnd={`url(#${markerId})`} />
              {label && (
                <foreignObject x={x1 + 7} y={crossesPhase ? y1 - 40 : y1 + 2}
                  width={crossesPhase ? columnGap - 14 : nodeWidth / 2 - 7} height={rowGap - 4}>
                  <div className={`flex h-full text-[11px] leading-3 [overflow-wrap:anywhere] ${
                    crossesPhase ? 'items-end justify-center pb-1 text-center' : 'items-center'
                  }`}>
                    <span className="min-w-0">{label}</span>
                  </div>
                </foreignObject>
              )}
            </g>
          );
        })}
      </svg>
    </div>
  );
}
