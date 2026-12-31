import { type CSSProperties, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, CodeXml, RotateCcw } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '../../ui/Button';
import { IconButton } from '../../ui/IconButton';
import { CodeBlock } from '../../chat/renderer/CodeBlock';
import { Quiz } from '../Quiz';
import { readLegacyQuiz } from './legacyQuiz';
import { dispatchSendPrompt, getThemeVizTokens } from '../bridge';
import {
  extractStreamingWidgetPreview,
  runWidget,
  type WidgetAction,
  type WidgetNodeData,
  type WidgetState
} from './WidgetRuntime';
import { WidgetNode } from './WidgetNode';

export interface WidgetBlockProps {
  code: string;
  title?: string;
  isStreaming?: boolean;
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
