import { type CSSProperties, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, CodeXml, RotateCcw } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '../../ui/Button';
import { IconButton } from '../../ui/IconButton';
import { Select } from '../../ui/Select';
import { handleTabKeyDown } from '../../../lib/tabs';
import { CodeBlock } from '../../chat/renderer/CodeBlock';
import { GeneratedIcon } from '../GeneratedIcon';
import { Quiz } from '../Quiz';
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
import { readLegacyQuiz } from './legacyQuiz';
import Chart, { EChartsOptionView } from '../Chart';
import { sanitizeSvg } from '../SvgBlock';
import { dispatchSendPrompt, getThemeVizTokens } from '../bridge';
import {
  extractStreamingWidgetPreview,
  readLegacySequence,
  runWidget,
  type KnownWidgetNode,
  type WidgetAction,
  type WidgetNodeData,
  type WidgetState,
  type WidgetSvgNode
} from './WidgetRuntime';
import { WidgetSequence } from './WidgetSequence';

export interface WidgetBlockProps {
  code: string;
  title?: string;
  isStreaming?: boolean;
}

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

function WidgetNode({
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

export default function WidgetBlock({ code, title, isStreaming = false }: WidgetBlockProps) {
  const [tree, setTree] = useState<WidgetNodeData | null>(null);
  const [widgetState, setWidgetState] = useState<WidgetState | null>(null);
  const [initialState, setInitialState] = useState<WidgetState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showCode, setShowCode] = useState(false);
  const [themeTick, setThemeTick] = useState(0);
  const lastCodeRef = useRef('');

  useEffect(() => {
    const observer = new MutationObserver(() => setThemeTick((t) => t + 1));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-accent'] });
    return () => observer.disconnect();
  }, []);

  const tokens = useMemo(() => {
    void themeTick;
    return getThemeVizTokens();
  }, [themeTick]);

  const preview = useMemo(() => extractStreamingWidgetPreview(code), [code]);
  const runSeqRef = useRef(0);
  const actionQueueRef = useRef<Promise<void>>(Promise.resolve());
  const mountedRef = useRef(true);
  const widgetStateRef = useRef<WidgetState | null>(widgetState);
  widgetStateRef.current = widgetState;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    const trimmed = String(code || '').trim();
    if (!trimmed) return;
    if (isStreaming && !trimmed.includes('render')) return;

    let cancelled = false;
    const seq = ++runSeqRef.current;
    const delay = isStreaming ? 220 : 0;
    const timer = setTimeout(() => {
      const stateToPass = lastCodeRef.current === trimmed ? widgetStateRef.current : null;
      runWidget(trimmed, stateToPass)
        .then((res) => {
          if (cancelled || !mountedRef.current || runSeqRef.current !== seq) return;
          lastCodeRef.current = trimmed;
          widgetStateRef.current = res.state;
          setTree(res.tree);
          setWidgetState(res.state);
          setInitialState(res.initialState);
          setError(null);
        })
        .catch((err: unknown) => {
          if (cancelled || !mountedRef.current || runSeqRef.current !== seq) return;
          if (!isStreaming) {
            setError(err instanceof Error ? err.message : 'Could not run interactive widget.');
          }
        });
    }, delay);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [code, isStreaming]);

  const handleStateChange = useCallback(
    (key: string, value: unknown) => {
      const nextState: WidgetState = { ...(widgetStateRef.current || {}), [key]: value };
      widgetStateRef.current = nextState;
      setWidgetState(nextState);
      const seq = ++runSeqRef.current;
      runWidget(code, nextState)
        .then((res) => {
          if (!mountedRef.current || runSeqRef.current !== seq) return;
          widgetStateRef.current = res.state;
          setTree(res.tree);
          setWidgetState(res.state);
          setError(null);
        })
        .catch((err: unknown) => {
          if (!mountedRef.current || runSeqRef.current !== seq) return;
          setError(err instanceof Error ? err.message : 'Widget update failed.');
        });
    },
    [code]
  );

  const handleAction = useCallback(
    (actionName: WidgetAction) => {
      actionQueueRef.current = actionQueueRef.current
        .catch(() => undefined)
        .then(async () => {
          const seq = ++runSeqRef.current;
          try {
            const res = await runWidget(code, widgetStateRef.current, actionName);
            if (!mountedRef.current || runSeqRef.current !== seq) return;
            widgetStateRef.current = res.state;
            setTree(res.tree);
            setWidgetState(res.state);
            setError(null);
            if (res.handled === false) {
              toast.info('This widget button has no action handler.');
            }
          } catch (err: unknown) {
            if (!mountedRef.current || runSeqRef.current !== seq) return;
            setError(err instanceof Error ? err.message : 'Widget action failed.');
          }
        });
    },
    [code]
  );

  const handleReset = useCallback(() => {
    if (!initialState) return;
    widgetStateRef.current = initialState;
    setWidgetState(initialState);
    const seq = ++runSeqRef.current;
    runWidget(code, initialState)
      .then((res) => {
        if (!mountedRef.current || runSeqRef.current !== seq) return;
        widgetStateRef.current = res.state;
        setTree(res.tree);
        setWidgetState(res.state);
        setError(null);
      })
      .catch((err: unknown) => {
        if (!mountedRef.current || runSeqRef.current !== seq) return;
        setError(err instanceof Error ? err.message : 'Could not reset widget.');
      });
  }, [code, initialState]);

  const cardTitle = tree?.type === 'card' ? (tree as { title?: string }).title : undefined;
  const displayTitle = title || cardTitle || preview.title || 'Interactive widget';

  const quiz = !isStreaming && lastCodeRef.current === code.trim() ? readLegacyQuiz(tree, displayTitle) : null;

  const bodyTree =
    tree?.type === 'card' && cardTitle === displayTitle
      ? { ...tree, title: '' }
      : tree;

  const nodes = tree?.type === 'card' ? tree.children ?? [] : tree ? [tree] : [];
  const visuals = nodes.filter(({ type }) => type === 'chart' || type === 'echarts' || type === 'svg');
  const standalone = visuals.length === 1 && nodes.every(
    (node) => node === visuals[0] || node.type === 'text' || node.type === 'caption' || node.type === 'title'
  );

  return (
    <section
      aria-label={displayTitle}
      className={`${standalone ? 'genui-inline' : 'genui-surface'} relative min-w-0`}
      style={tokens.vars as CSSProperties}
    >
      <div className="mb-4 flex items-center justify-between gap-3">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <h4 className="genui-title min-w-0 text-ink">{displayTitle}</h4>
          {isStreaming && (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-line bg-surface-secondary px-2.5 py-0.5 text-caption font-medium text-muted">
              <span className="size-1.5 animate-pulse rounded-full bg-accent" />
              Building…
            </span>
          )}
        </div>
        <div className="genui-actions">
          {initialState && Object.keys(initialState).length > 0 && !isStreaming && !quiz && (
            <IconButton size="sm" label="Reset controls" onClick={handleReset}>
              <RotateCcw className="size-3.5" />
            </IconButton>
          )}
          <IconButton
            size="sm"
            label={showCode ? 'Show widget' : 'Show widget code'}
            pressed={showCode}
            onClick={() => setShowCode((v) => !v)}
          >
            <CodeXml className="size-3.5" />
          </IconButton>
        </div>
      </div>

      {showCode ? (
        <CodeBlock language="javascript">{code}</CodeBlock>
      ) : error && !isStreaming ? (
        <div className="flex items-center justify-between gap-2 rounded-[12px] border border-warning/35 bg-warning/10 px-4 py-3 text-small text-ink">
          <div className="flex min-w-0 items-center gap-2">
            <AlertTriangle className="size-4 shrink-0 text-warning" aria-hidden="true" />
            <span className="truncate font-mono text-caption">{error}</span>
          </div>
          <Button
            size="xs"
            variant="primary"
            onClick={() => {
              const ok = dispatchSendPrompt(
                `Fix this error in the interactive widget "${displayTitle}": ${error}`
              );
              if (!ok) toast.info('Wait for the current reply to finish or open a chat to fix this widget.');
            }}
          >
            Fix with Aryama
          </Button>
        </div>
      ) : quiz ? (
        <div className="grid gap-4">
          {quiz.subtitle && <p className="text-small text-muted">{quiz.subtitle}</p>}
          {!!quiz.prefix.length && (
            <WidgetNode
              node={{ type: 'card', children: quiz.prefix }}
              state={widgetState}
              onChange={handleStateChange}
              onAction={handleAction}
              isDark={tokens.isDark}
            />
          )}
          <Quiz key={code} title={displayTitle} questions={quiz.questions} />
          {!!quiz.suffix.length && (
            <WidgetNode
              node={{ type: 'card', children: quiz.suffix }}
              state={widgetState}
              onChange={handleStateChange}
              onAction={handleAction}
              isDark={tokens.isDark}
            />
          )}
        </div>
      ) : bodyTree ? (
        <WidgetNode
          node={bodyTree}
          state={widgetState}
          onChange={handleStateChange}
          onAction={handleAction}
          isDark={tokens.isDark}
        />
      ) : (
        <div role="status" className="grid gap-4">
          {(preview.hasSvg || preview.hasChart) && (
            <div className="genui-stage h-48 w-full animate-pulse" />
          )}
          {preview.metrics.length > 0 && (
            <div className="grid grid-cols-[repeat(auto-fit,minmax(150px,1fr))] gap-3">
              {preview.metrics.map((label, i) => (
                <div key={i} className="genui-metric">
                  <div className="text-caption font-medium text-muted">{label}</div>
                  <div className="mt-2 h-5 w-16 animate-pulse rounded bg-surface-secondary" />
                </div>
              ))}
            </div>
          )}
          {preview.controls.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {preview.controls.map((label, i) => (
                <span
                  key={i}
                  className="rounded-full border border-line/70 bg-surface-secondary/60 px-2.5 py-0.5 text-caption text-muted"
                >
                  {label}
                </span>
              ))}
            </div>
          )}
          {!preview.hasSvg && !preview.hasChart && preview.metrics.length === 0 && preview.controls.length === 0 && (
            <div className="flex items-center gap-2 py-2 text-small text-muted">
              <span className="size-2 animate-pulse rounded-full bg-accent" />
              Building interactive visualization…
            </div>
          )}
        </div>
      )}
    </section>
  );
}
