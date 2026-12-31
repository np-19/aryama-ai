import { useState } from 'react';
import { Button } from '../../ui/Button';
import { Select } from '../../ui/Select';
import { handleTabKeyDown } from '../../../lib/tabs';
import { GeneratedIcon } from '../GeneratedIcon';
import {
  GenUIBadge,
  GenUICallout,
  GenUIMetric,
  GenUISegmented,
  GenUISlider,
  GenUIStepper,
  GenUITable,
  GenUIToggle
} from '../primitives';
import {
  GenUIAccordion,
  GenUIBarList,
  GenUICode,
  GenUIDiff,
  GenUIFormula,
  GenUIPlayer,
  GenUIProgress,
  GenUITimeline,
  GenUITreeView
} from '../richPrimitives';
import { GenUIFileWorkspace, GenUIFolderTree } from '../filePrimitives';
import Chart, { EChartsOptionView } from '../Chart';
import { sanitizeSvg } from '../SvgBlock';
import {
  readLegacySequence,
  type KnownWidgetNode,
  type WidgetAction,
  type WidgetNodeData,
  type WidgetState,
  type WidgetSvgNode
} from './WidgetRuntime';
import { WidgetSequence } from './WidgetSequence';

const GRID_COLS: Record<number, string> = {
  1: 'grid-cols-1',
  2: 'grid-cols-1 sm:grid-cols-2',
  3: 'grid-cols-2 sm:grid-cols-3',
  4: 'grid-cols-2 sm:grid-cols-4'
};

function renderSvgNode(node: WidgetSvgNode, isDark: boolean) {
  const raw = String(node.markup || '').trim();
  const full = /^<svg\b/i.test(raw)
    ? raw
    : `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${node.viewBox || '0 0 640 260'}">${raw}</svg>`;
  const parsed = sanitizeSvg(full, false, isDark);
  if (!parsed?.markup) {
    return (
      <div className="py-4 text-center text-small text-muted">
        SVG preview unavailable.
      </div>
    );
  }
  return (
    <div
      className="genui-stage genui-widget-svg overflow-x-auto p-3.5"
      dangerouslySetInnerHTML={{ __html: parsed.markup }}
    />
  );
}

const COMPACT_ROW_TYPES = new Set(['button', 'badge', 'caption', 'title', 'stepper', 'segmented']);

interface WidgetNodeProps {
  node: WidgetNodeData;
  state: WidgetState | null;
  onChange: (key: string, value: unknown) => void;
  onAction: (action: WidgetAction) => void;
  isDark: boolean;
}

export function WidgetNode({
  node: rawNode,
  state,
  onChange,
  onAction,
  isDark
}: WidgetNodeProps) {
  if (!rawNode || typeof rawNode !== 'object') return null;
  const node = rawNode as KnownWidgetNode;

  switch (node.type) {
    case 'card':
      return (
        <div className="grid gap-4">
          {(node.title || node.subtitle) && (
            <div>
              {node.title && (
                <h4 className="text-[16px] font-semibold tracking-tight text-ink">{node.title}</h4>
              )}
              {node.subtitle && (
                <p className="mt-0.5 text-small leading-relaxed text-muted">{node.subtitle}</p>
              )}
            </div>
          )}
          {(node.children || []).map((child, idx) => (
            <WidgetNode
              key={idx}
              node={child}
              state={state}
              onChange={onChange}
              onAction={onAction}
              isDark={isDark}
            />
          ))}
        </div>
      );

    case 'row':
      return (
        <div className="flex flex-wrap items-center" style={{ gap: node.gap || 10 }}>
          {(node.children || []).map((child, idx) => {
            const childType = (child as KnownWidgetNode | null)?.type;
            const compact = typeof childType === 'string' && COMPACT_ROW_TYPES.has(childType);
            return (
              <div key={idx} className={compact ? 'shrink-0' : 'min-w-0 flex-1'}>
                <WidgetNode
                  node={child}
                  state={state}
                  onChange={onChange}
                  onAction={onAction}
                  isDark={isDark}
                />
              </div>
            );
          })}
        </div>
      );

    case 'grid': {
      const children = node.children || [];
      const allMetrics = children.length > 0 && children.every((c) => c && (c as KnownWidgetNode).type === 'metric');
      const useAutoFit = allMetrics || (node.cols === 2 && children.length > 4);
      const gridCls = useAutoFit
        ? 'grid-cols-[repeat(auto-fit,minmax(min(100%,175px),1fr))]'
        : GRID_COLS[node.cols ?? 2] || GRID_COLS[2];
      return (
        <div className={`grid gap-3 ${gridCls}`}>
          {children.map((child, idx) => (
            <WidgetNode
              key={idx}
              node={child}
              state={state}
              onChange={onChange}
              onAction={onAction}
              isDark={isDark}
            />
          ))}
        </div>
      );
    }

    case 'title':
      return <h5 className="text-[14.5px] font-semibold tracking-tight text-ink">{node.text}</h5>;

    case 'text': {
      const sequence = readLegacySequence(node.text);
      if (sequence) return <WidgetSequence {...sequence} />;
      return (
        <p className="text-small leading-relaxed text-ink-soft">
          {node.icon && typeof node.text === 'string' && node.text.trim() ? (
            <span className="inline-flex max-w-full items-center gap-1.5">
              <GeneratedIcon name={node.icon} />
              <span className="min-w-0">{node.text}</span>
            </span>
          ) : node.text}
        </p>
      );
    }

    case 'sequence':
      return <WidgetSequence label={node.label} values={node.values} index={node.index} checkpoint={node.checkpoint} />;

    case 'caption':
      return <p className="text-caption leading-relaxed text-muted">{node.text}</p>;

    case 'metric':
      return <GenUIMetric label={node.label || ''} value={node.value ?? ''} detail={node.detail} />;

    case 'badge':
      return <GenUIBadge label={node.label || ''} tone={node.tone} />;

    case 'callout':
      return <GenUICallout tone={node.tone} title={node.title} body={node.body} />;

    case 'divider':
      return <hr className="border-line/70" />;

    case 'spacer':
      return <div style={{ height: Math.max(4, Math.min(32, Number(node.size) || 8)) }} />;

    case 'table':
      return <GenUITable headers={node.headers} rows={node.rows || []} />;

    case 'slider': {
      const val = Number(state?.[node.key] ?? node.min ?? 0);
      const min = typeof node.min === 'number' && Number.isFinite(node.min) ? node.min : 0;
      const max = typeof node.max === 'number' && Number.isFinite(node.max) ? node.max : 100;
      const step = typeof node.step === 'number' && Number.isFinite(node.step) && node.step > 0 ? node.step : 1;
      return (
        <GenUISlider
          label={node.label || node.key}
          min={min}
          max={max}
          step={step}
          value={val}
          unit={node.unit}
          onChange={(nextVal) => onChange(node.key, nextVal)}
        />
      );
    }

    case 'toggle':
      return (
        <GenUIToggle
          label={node.label || node.key}
          checked={Boolean(state?.[node.key])}
          onChange={(checked) => onChange(node.key, checked)}
        />
      );

    case 'segmented': {
      const options = node.options || [];
      const current = String(state?.[node.key] ?? options[0]?.value ?? '');
      return (
        <GenUISegmented
          label={node.label}
          options={options}
          value={current}
          onChange={(val) => onChange(node.key, val)}
        />
      );
    }

    case 'stepper': {
      const val = Number(state?.[node.key] ?? node.min ?? 0);
      const min = typeof node.min === 'number' && Number.isFinite(node.min) ? node.min : 0;
      const max = typeof node.max === 'number' && Number.isFinite(node.max) ? node.max : 20;
      const step = typeof node.step === 'number' && Number.isFinite(node.step) && node.step > 0 ? node.step : 1;
      return (
        <GenUIStepper
          label={node.label || node.key}
          value={val}
          min={min}
          max={max}
          step={step}
          onChange={(nextVal) => onChange(node.key, nextVal)}
        />
      );
    }

    case 'button': {
      const variant = node.tone === 'primary' ? 'primary' : node.tone === 'danger' ? 'danger' : 'outline';
      return (
        <Button
          size="sm"
          variant={variant}
          onClick={() => {
            if (node.patch && typeof node.patch === 'object') {
              onAction({ patch: node.patch });
            } else if (Number.isInteger(node.callbackIndex)) {
              onAction({ callbackIndex: node.callbackIndex as number, label: node.label || 'Action' });
            } else {
              onAction(node.action || 'reset');
            }
          }}
        >
          {typeof node.label === 'string' && node.label.trim() && <GeneratedIcon name={node.icon} />}
          {node.label}
        </Button>
      );
    }

    case 'svg':
      return renderSvgNode(node, isDark);

    case 'chart':
      return (
        <Chart
          kind={node.kind}
          labels={node.labels}
          seriesNames={node.seriesNames}
          values={node.values}
          unit={node.unit}
        />
      );

    case 'echarts':
      return <EChartsOptionView option={node.option} height={node.height} />;

    case 'input':
      return (
        <label className="grid gap-1.5 text-small">
          <span className="font-medium text-ink">{node.label || node.key}</span>
          <input
            type="text"
            placeholder={node.placeholder || ''}
            value={String(state?.[node.key] ?? '')}
            onChange={(e) => onChange(node.key, e.target.value)}
            className="ui-input-field h-9 w-full px-3 text-small text-ink"
          />
        </label>
      );

    case 'select': {
      const opts = node.options || [];
      const current = String(state?.[node.key] ?? opts[0]?.value ?? '');
      return (
        <div className="grid gap-1.5 text-small">
          <span className="font-medium text-ink">{node.label || node.key}</span>
          <Select
            aria-label={node.label || node.key}
            size="md"
            options={opts}
            value={current}
            onChange={(val) => onChange(node.key, String(val))}
          />
        </div>
      );
    }

    case 'tabs':
      return (
        <WidgetTabs
          tabs={node.tabs || []}
          state={state}
          onChange={onChange}
          onAction={onAction}
          isDark={isDark}
        />
      );

    case 'code':
      return <GenUICode language={node.language} code={node.content || ''} title={node.title} />;

    case 'diff':
      return (
        <GenUIDiff
          before={node.before || ''}
          after={node.after || ''}
          beforeLabel={node.beforeLabel}
          afterLabel={node.afterLabel}
          files={node.files}
          title={node.title}
        />
      );

    case 'patch':
      return <GenUIDiff files={node.files || []} title={node.title} />;

    case 'files':
      return (
        <GenUIFileWorkspace
          files={node.files || []}
          title={node.title}
          defaultFile={node.defaultFile}
        />
      );

    case 'folderTree':
      return (
        <GenUIFolderTree
          entries={node.entries || []}
          rootName={node.rootName}
          title={node.title}
        />
      );

    case 'math':
      return <GenUIFormula expression={node.expression || ''} label={node.label} display={node.display !== false} />;

    case 'timeline':
      return <GenUITimeline items={node.items || []} />;

    case 'progress':
      return (
        <GenUIProgress
          label={node.label || ''}
          value={Number(node.value) || 0}
          max={node.max}
          detail={node.detail}
          tone={node.tone}
        />
      );

    case 'bars':
      return <GenUIBarList items={node.items || []} unit={node.unit} max={node.max} />;

    case 'accordion':
      return <GenUIAccordion items={node.items || []} allowMultiple={node.allowMultiple !== false} />;

    case 'tree':
      return <GenUITreeView data={node.data} title={node.title} />;

    case 'player': {
      const min = typeof node.min === 'number' && Number.isFinite(node.min) ? node.min : 0;
      const max = typeof node.max === 'number' && Number.isFinite(node.max) ? node.max : 0;
      const step = typeof node.step === 'number' && Number.isFinite(node.step) && node.step > 0 ? node.step : 1;
      const val = Number(state?.[node.key] ?? min);
      return (
        <GenUIPlayer
          label={node.label}
          value={val}
          min={min}
          max={max}
          step={step}
          intervalMs={node.intervalMs}
          onChange={(nextVal) => onChange(node.key, nextVal)}
        />
      );
    }

    default:
      return null;
  }
}

function WidgetTabs({
  tabs,
  state,
  onChange,
  onAction,
  isDark
}: {
  tabs: Array<{ label: string; children: WidgetNodeData[] }>;
  state: WidgetState | null;
  onChange: (key: string, value: unknown) => void;
  onAction: (action: WidgetAction) => void;
  isDark: boolean;
}) {
  const [active, setActive] = useState(0);
  if (!tabs.length) return null;
  const safe = Math.min(active, tabs.length - 1);
  const tabIds = tabs.map((_, i) => String(i));
  const idFor = (id: string) => `widget-tab-${id}`;

  return (
    <div className="grid gap-3.5">
      <div
        role="tablist"
        className="genui-tabs-rail inline-flex w-fit max-w-full flex-nowrap items-center gap-1 overflow-x-auto rounded-[10px] border border-line/80 bg-surface-secondary p-1"
      >
        {tabs.map((tab, i) => {
          const selected = i === safe;
          return (
            <button
              key={`${tab.label}-${i}`}
              id={idFor(String(i))}
              type="button"
              role="tab"
              aria-selected={selected}
              tabIndex={selected ? 0 : -1}
              onClick={() => setActive(i)}
              onKeyDown={(event) => handleTabKeyDown(event, tabIds, String(safe), (next) => setActive(Number(next)), idFor)}
              className={`inline-flex shrink-0 items-center whitespace-nowrap rounded-[7px] px-3 py-1.5 text-small transition-colors ${
                selected
                  ? 'bg-accent-fill font-medium text-accent-fill-ink shadow-xs'
                  : 'text-muted hover:bg-hover hover:text-ink'
              }`}
            >
              {tab.label}
            </button>
          );
        })}
      </div>
      <div role="tabpanel" className="grid gap-3">
        {(tabs[safe]?.children || []).map((child, idx) => (
          <WidgetNode
            key={idx}
            node={child}
            state={state}
            onChange={onChange}
            onAction={onAction}
            isDark={isDark}
          />
        ))}
      </div>
    </div>
  );
}
