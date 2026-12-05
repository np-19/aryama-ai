import { lazy, Suspense, useEffect, useId, useRef, useState } from 'react';
import { Download } from 'lucide-react';
import { toast } from 'sonner';
import { ErrorBoundary } from '../../components/ui/ErrorBoundary';
import { BlockFrame, SourcePanel } from '../BlockFrame';
import { useBlockExpanded } from '../blockContext';
import { DIAGRAM_FONT, DIAGRAM_NODE_FONT_SIZE } from '../diagramLayout';
import { downloadPng, downloadSvg } from '../exportImage';
import { useWidth } from './useWidth';

const LAYOUT_TIMEOUT_MS = 5000;
const MAX_INLINE_HEIGHT = 370;
const MIN_INLINE_SCALE = 11 / DIAGRAM_NODE_FONT_SIZE;
const ExpandedDiagram = lazy(() => import('./ExpandedDiagram'));
const LAYOUT_OPTIONS = [
  { value: 'auto', label: 'Auto' },
  { value: 'wide', label: 'Wide' },
  { value: 'stacked', label: 'Stacked' }
];

function useDiagramLayouts(model, ready) {
  const [result, setResult] = useState(null);
  useEffect(() => {
    if (!ready) return undefined;
    let worker;
    let timer;
    let active = true;
    const stop = () => {
      active = false;
      clearTimeout(timer);
      worker?.terminate();
    };
    const finish = (layouts) => {
      if (!active) return;
      stop();
      setResult({ model, layouts });
    };
    try {
      worker = new Worker(new URL('../diagramLayout.worker.js', import.meta.url), { type: 'module' });
      worker.onmessage = ({ data }) => finish(data);
      worker.onerror = (event) => {
        event.preventDefault();
        finish(null);
      };
      worker.onmessageerror = () => finish(null);
      timer = setTimeout(() => finish(null), LAYOUT_TIMEOUT_MS);
      worker.postMessage(model);
    } catch {
      finish(null);
    }
    return stop;
  }, [model, ready]);
  return result?.model === model ? result.layouts : undefined;
}

function Label({ x, y, lines, lineHeight, ...props }) {
  return (
    <text x={x} y={y} fontFamily={DIAGRAM_FONT} {...props}>
      {lines.map((line, index) => (
        <tspan key={index} x={x} dy={index ? lineHeight : 0}>{line}</tspan>
      ))}
    </text>
  );
}

function DiagramSvg({ layout, title, selectedId, onSelect, svgRef, scale }) {
  const arrow = `diagram-arrow-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  return (
    <svg
      ref={svgRef}
      data-testid="native-diagram"
      role="group"
      aria-label={title}
      viewBox={`0 0 ${layout.width} ${layout.height}`}
      width={Math.floor(layout.width * scale)}
      height={Math.floor(layout.height * scale)}
      className="block mx-auto max-w-none"
    >
      <title>{title}</title>
      <defs>
        <marker id={arrow} markerWidth="8" markerHeight="8" viewBox="0 0 8 8" refX="8" refY="4" orient="auto" markerUnits="userSpaceOnUse">
          <path d="M1 1 L7 4 L1 7" fill="none" stroke="var(--muted)" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
        </marker>
      </defs>
      {layout.groups.map(({ id, x, y, width, height }) => (
        <rect key={id} x={x} y={y} width={width} height={height} rx="9" fill="var(--raised)" fillOpacity="0.2" stroke="var(--line-strong)" strokeDasharray="4 4" />
      ))}
      {layout.edges.map(({ id, paths, lines, labelPosition }) => (
        <g key={id}>
          {paths.map(({ points, arrow: end }, index) => (
            <polyline key={index} points={points} fill="none" stroke="var(--muted)" strokeWidth="1.35" strokeLinejoin="round" markerEnd={end ? `url(#${arrow})` : undefined} />
          ))}
          {labelPosition ? (
            <Label x={labelPosition.x + labelPosition.width / 2} y={labelPosition.y + 12} lines={lines} lineHeight={14}
              fill="var(--ink-soft)" textAnchor="middle" fontSize="11" />
          ) : null}
        </g>
      ))}
      {layout.groups.map(({ id, x, y, lines }) => (
        <Label key={id} x={x + 12} y={y + 16} lines={lines} lineHeight={14} fill="var(--ink-soft)"
          stroke="var(--raised)" strokeWidth="3" strokeLinejoin="round" paintOrder="stroke" fontSize="11" fontWeight="600" />
      ))}
      {layout.nodes.map(({ id, label, kind, lines, x, y, width, height }) => {
        const selected = selectedId === id;
        const tint = kind === 'external' ? 'var(--c2)' : 'var(--c1)';
        return (
          <g
            key={id}
            role="button"
            tabIndex={0}
            aria-label={label}
            aria-pressed={selected}
            className="group/node cursor-pointer outline-none"
            onClick={() => onSelect(id)}
            onKeyDown={(event) => {
              if (event.key !== ' ' && event.key !== 'Enter') return;
              event.preventDefault();
              onSelect(id);
            }}
          >
            <rect x={x} y={y} width={width} height={height} rx="7" fill="var(--raised)" />
            {kind !== 'step' ? (
              <rect x={x} y={y} width={width} height={height} rx="7" fill={tint} fillOpacity="0.1" />
            ) : null}
            <rect
              x={x} y={y} width={width} height={height} rx="7" fill="none"
              stroke={selected ? 'var(--accent)' : 'var(--line-strong)'} strokeWidth={selected ? 1.7 : 1}
              className="group-hover/node:stroke-ink group-focus-visible/node:stroke-ink group-focus-visible/node:stroke-[2.5]"
            />
            <Label x={x + width / 2} y={y + height / 2 + 4 - (lines.length - 1) * 8} lines={lines} lineHeight={16}
              textAnchor="middle" fill="var(--ink)" fontSize={DIAGRAM_NODE_FONT_SIZE} fontWeight="600" />
          </g>
        );
      })}
    </svg>
  );
}

function RelationshipList({ edges, labelFor, onSelect, selected }) {
  return (
    <ul className="space-y-1 text-small break-words text-ink-soft">
      {edges.map(({ id, from, to, label }) => (
        <li key={id}>
          {onSelect ? (
            <button type="button" className="rounded underline-offset-2 hover:underline focus-visible:underline" onClick={() => onSelect(from === selected ? to : from)}>
              {labelFor(from)} → {labelFor(to)}{label ? ` · ${label}` : ''}
            </button>
          ) : <>{labelFor(from)} → {labelFor(to)}{label ? ` · ${label}` : ''}</>}
        </li>
      ))}
    </ul>
  );
}

function DiagramFallback({ model, source, labelFor }) {
  const { warnings, nodes, edges } = model;
  return (
    <div className="space-y-2.5" data-testid="diagram-fallback">
      <p role="status" className="text-small font-medium text-warning">Could not draw this diagram.</p>
      {warnings.length ? (
        <ul className="list-disc space-y-1 pl-5 text-small break-words text-muted">
          {warnings.map((warning, index) => <li key={index}>{warning}</li>)}
        </ul>
      ) : null}
      {nodes.length ? <p className="text-small break-words text-ink-soft">{nodes.map((node) => node.label).join(' · ')}</p> : null}
      <RelationshipList edges={edges} labelFor={labelFor} />
      <details className="text-small text-muted">
        <summary className="cursor-pointer">Diagram source</summary>
        <SourcePanel source={source} />
      </details>
    </div>
  );
}

function DiagramOverview({ model }) {
  const ungrouped = model.nodes.filter((node) => !node.group);
  const groups = model.groups.map(({ id, label }) => ({
    id, label, nodes: model.nodes.filter((node) => node.group === id)
  }));
  if (ungrouped.length) groups.unshift({ id: '', label: 'Components', nodes: ungrouped });

  return (
    <div className="space-y-2.5" data-testid="diagram-overview">
      <dl className="divide-y divide-line text-small">
        {groups.map(({ id, label, nodes }) => (
          <div key={id} className="grid gap-1 py-2 first:pt-0 last:pb-0 sm:grid-cols-[minmax(100px,0.34fr)_1fr] sm:gap-3">
            <dt className="font-medium break-words text-ink">{label}</dt>
            <dd className="m-0 break-words text-ink-soft">{nodes.map((node) => node.label).join(' · ')}</dd>
          </div>
        ))}
      </dl>
      <p className="text-xs text-muted">Expand to view the {model.edges.length} {model.edges.length === 1 ? 'connection' : 'connections'}.</p>
    </div>
  );
}

function DiagramBody({ layouts, model, view, title, svgRef }) {
  const expanded = useBlockExpanded();
  const [selected, setSelected] = useState(null);
  const canvasRef = useRef(null);
  const width = useWidth(canvasRef);
  const preferred = layouts.wide?.width <= width ? layouts.wide : layouts.stacked || layouts.wide;
  const candidates = [layouts.wide, layouts.stacked].filter(Boolean).map((layout) => ({
    layout,
    scale: Math.min(1, (width - 2) / layout.width, MAX_INLINE_HEIGHT / layout.height)
  }));
  const inline = candidates.sort((left, right) => right.scale - left.scale)[0];
  const overview = !expanded && inline.scale < MIN_INLINE_SCALE;
  const layout = expanded ? layouts[view] || preferred : inline.layout;
  const node = model.nodes.find(({ id }) => id === selected);
  const labelFor = (id) => model.nodes.find((item) => item.id === id)?.label || id;
  const diagram = <DiagramSvg layout={layout} title={title} selectedId={node?.id}
    onSelect={(id) => setSelected((previous) => previous === id ? null : id)}
    svgRef={svgRef} scale={expanded || overview ? 1 : inline.scale} />;
  const fallback = <div className="max-h-[58vh] overflow-auto" role="region" aria-label="Diagram canvas" tabIndex={0}>{diagram}</div>;

  return (
    <div ref={canvasRef} className="min-w-0" data-testid={expanded ? 'expanded-diagram-body' : 'inline-diagram-body'}>
      {overview ? <DiagramOverview model={model} /> : null}
      {expanded ? (
        <ErrorBoundary fallback={fallback} resetKey={view}>
          <Suspense fallback={fallback}>
            <ExpandedDiagram key={layout === layouts.wide ? 'wide' : 'stacked'} layout={layout}>{diagram}</ExpandedDiagram>
          </Suspense>
        </ErrorBoundary>
      ) : <div hidden={overview}>{diagram}</div>}
      {node && !overview ? (
        <div aria-live="polite" className="mt-2 space-y-1 border-t border-line pt-2 text-small break-words">
          <p className="font-medium text-ink">{node.label}</p>
          {node.detail ? <p className="text-muted">{node.detail}</p> : null}
          <RelationshipList
            edges={model.edges.filter(({ from, to }) => from === node.id || to === node.id)}
            labelFor={labelFor} onSelect={setSelected} selected={node.id}
          />
        </div>
      ) : null}
    </div>
  );
}

export function NativeDiagramBlock({ model, source, streaming }) {
  const [view, setView] = useState('auto');
  const svgRef = useRef(null);
  const layouts = useDiagramLayouts(model, !streaming && model.warnings.length === 0);
  const hasLayout = Boolean(layouts?.wide || layouts?.stacked);
  const failed = !streaming && (model.warnings.length > 0 || (layouts !== undefined && !hasLayout));
  const title = model.title || (model.type === 'architecture' ? 'Architecture diagram' : 'Flowchart');
  const labelFor = (id) => model.nodes.find((node) => node.id === id)?.label || id;

  const exportDiagram = (format) => {
    if (!svgRef.current) return;
    const svg = svgRef.current.cloneNode(true);
    const [, , width, height] = svg.getAttribute('viewBox').split(' ').map(Number);
    const size = { width, height };
    svg.removeAttribute('class');
    svg.setAttribute('role', 'img');
    for (const node of svg.querySelectorAll('[tabindex]')) {
      node.removeAttribute('tabindex');
      node.removeAttribute('role');
      node.removeAttribute('aria-pressed');
    }
    if (format === 'svg') downloadSvg(svg.outerHTML, size, title);
    else downloadPng(svg.outerHTML, size, title).catch(() => toast.error('Could not export PNG.'));
  };

  return (
    <BlockFrame
      kind="diagram"
      title={title}
      origin="model"
      source={source}
      streaming={streaming}
      empty={streaming}
      emptyText="Drawing when the diagram is complete…"
      expandable={hasLayout}
      preserveOnExpand
      segmented={layouts?.wide && layouts?.stacked ? {
        value: view, options: LAYOUT_OPTIONS, onChange: setView, ariaLabel: 'Diagram layout', expandedOnly: true
      } : null}
      actions={hasLayout ? [
        { id: 'svg', label: 'Download SVG', icon: <Download />, onClick: () => exportDiagram('svg') },
        { id: 'png', label: 'Download PNG', icon: <Download />, onClick: () => exportDiagram('png') }
      ] : []}
    >
      {failed ? <DiagramFallback model={model} source={source} labelFor={labelFor} /> : hasLayout ? (
        <DiagramBody layouts={layouts} model={model} view={view} title={title} svgRef={svgRef} />
      ) : <p role="status" className="py-2 text-small text-muted">Drawing diagram…</p>}
    </BlockFrame>
  );
}
