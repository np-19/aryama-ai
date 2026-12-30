import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Copy,
  Pause,
  Play,
  SkipBack
} from 'lucide-react';
import { toast } from 'sonner';
import { cn } from '../../lib/cn';
import { Button } from '../ui/Button';
import { IconButton } from '../ui/IconButton';
import { CodeBlock } from '../chat/renderer/CodeBlock';
import { CalloutBody } from './CalloutBody';
import { GenUIBadge } from './primitives';

export interface GenUICodeProps {
  language?: string;
  code: string;
  title?: string;
}

export function GenUICode({ language, code, title }: GenUICodeProps) {
  return (
    <div className="min-w-0">
      {title ? <div className="mb-1.5 text-caption font-medium text-muted">{title}</div> : null}
      <CodeBlock language={language}>{code}</CodeBlock>
    </div>
  );
}

interface DiffLine {
  kind: 'same' | 'add' | 'del';
  oldLine?: number;
  newLine?: number;
  text: string;
}

const MAX_DIFF_LINES = 400;

function computeLineDiff(beforeText: string, afterText: string): {
  lines: DiffLine[];
  added: number;
  removed: number;
} {
  const a = String(beforeText ?? '').split(/\r?\n/).slice(0, MAX_DIFF_LINES);
  const b = String(afterText ?? '').split(/\r?\n/).slice(0, MAX_DIFF_LINES);
  const m = a.length;
  const n = b.length;

  // DP table for line-level LCS
  const dp: Uint16Array[] = Array.from({ length: m + 1 }, () => new Uint16Array(n + 1));
  for (let i = m - 1; i >= 0; i -= 1) {
    for (let j = n - 1; j >= 0; j -= 1) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }

  const lines: DiffLine[] = [];
  let i = 0;
  let j = 0;
  let oldNum = 1;
  let newNum = 1;
  let added = 0;
  let removed = 0;

  while (i < m && j < n) {
    if (a[i] === b[j]) {
      lines.push({ kind: 'same', oldLine: oldNum++, newLine: newNum++, text: a[i] });
      i += 1;
      j += 1;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      lines.push({ kind: 'del', oldLine: oldNum++, text: a[i] });
      removed += 1;
      i += 1;
    } else {
      lines.push({ kind: 'add', newLine: newNum++, text: b[j] });
      added += 1;
      j += 1;
    }
  }
  while (i < m) {
    lines.push({ kind: 'del', oldLine: oldNum++, text: a[i++] });
    removed += 1;
  }
  while (j < n) {
    lines.push({ kind: 'add', newLine: newNum++, text: b[j++] });
    added += 1;
  }

  return { lines, added, removed };
}

export interface DiffFileEntry {
  path: string;
  before: string;
  after: string;
  status?: 'M' | 'A' | 'D' | 'modified' | 'added' | 'deleted';
}

export interface GenUIDiffProps {
  before?: string;
  after?: string;
  beforeLabel?: string;
  afterLabel?: string;
  files?: DiffFileEntry[];
  title?: string;
}

function normalizeDiffStatus(entry: DiffFileEntry): 'A' | 'D' | 'M' {
  if (entry.status === 'A' || entry.status === 'added') return 'A';
  if (entry.status === 'D' || entry.status === 'deleted') return 'D';
  if (entry.status === 'M' || entry.status === 'modified') return 'M';
  if (!entry.before && entry.after) return 'A';
  if (entry.before && !entry.after) return 'D';
  return 'M';
}

function buildUnifiedPatch(
  entries: Array<{ path: string; status: 'A' | 'D' | 'M'; diff: { lines: DiffLine[] } }>,
): string {
  return entries
    .map(({ path, status, diff }) => {
      const aPath = status === 'A' ? '/dev/null' : `a/${path}`;
      const bPath = status === 'D' ? '/dev/null' : `b/${path}`;
      const body = diff.lines
        .map((l) => `${l.kind === 'add' ? '+' : l.kind === 'del' ? '-' : ' '}${l.text}`)
        .join('\n');
      return `diff --git a/${path} b/${path}\n--- ${aPath}\n+++ ${bPath}\n@@ -1 +1 @@\n${body}`;
    })
    .join('\n');
}

export function GenUIDiff({
  before = '',
  after = '',
  beforeLabel = 'Before',
  afterLabel = 'After',
  files,
  title
}: GenUIDiffProps) {
  const [mode, setMode] = useState<'unified' | 'split'>('unified');
  const [copied, setCopied] = useState(false);
  const [activeFileIdx, setActiveFileIdx] = useState(0);

  const isMultiFile = Array.isArray(files) && files.length > 0;

  const multiEntries = useMemo(() => {
    if (!isMultiFile) return [];
    return files.map((f) => ({
      path: f.path,
      before: f.before ?? '',
      after: f.after ?? '',
      status: normalizeDiffStatus(f),
      diff: computeLineDiff(f.before ?? '', f.after ?? '')
    }));
  }, [files, isMultiFile]);

  const singleDiff = useMemo(
    () => (isMultiFile ? null : computeLineDiff(before, after)),
    [before, after, isMultiFile]
  );

  const safeIdx = isMultiFile ? Math.min(activeFileIdx, Math.max(0, multiEntries.length - 1)) : 0;
  const activeEntry = isMultiFile ? multiEntries[safeIdx] : null;
  const { lines, added, removed } = activeEntry ? activeEntry.diff : singleDiff!;

  const totalAdded = isMultiFile
    ? multiEntries.reduce((acc, e) => acc + e.diff.added, 0)
    : added;
  const totalRemoved = isMultiFile
    ? multiEntries.reduce((acc, e) => acc + e.diff.removed, 0)
    : removed;

  const copyText = async () => {
    try {
      const payload = isMultiFile ? buildUnifiedPatch(multiEntries) : String(after ?? '');
      await navigator.clipboard.writeText(payload);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      toast.error(isMultiFile ? 'Could not copy patch.' : 'Could not copy updated code.');
    }
  };

  const downloadPatch = () => {
    if (!isMultiFile) return;
    const patchText = buildUnifiedPatch(multiEntries);
    const blob = new Blob([patchText], { type: 'text/x-diff;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${(title || 'changes').toLowerCase().replace(/[^a-z0-9-_]+/g, '-')}.patch`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const diffBody =
    mode === 'unified' ? (
      <div className="overflow-x-auto font-mono text-[calc(12px*var(--fs))] leading-[1.6]">
        {lines.map((line, idx) => (
          <div
            key={idx}
            className={cn(
              'flex min-w-max items-baseline px-2',
              line.kind === 'add' && 'bg-success/[0.11] text-ink',
              line.kind === 'del' && 'bg-danger/[0.10] text-ink',
              line.kind === 'same' && 'text-ink-soft'
            )}
          >
            <span className="w-8 shrink-0 select-none pr-1.5 text-right text-caption tabular-nums text-muted">
              {line.oldLine ?? ''}
            </span>
            <span className="w-8 shrink-0 select-none pr-2 text-right text-caption tabular-nums text-muted">
              {line.newLine ?? ''}
            </span>
            <span
              className={cn(
                'w-4 shrink-0 select-none font-semibold',
                line.kind === 'add' && 'text-success',
                line.kind === 'del' && 'text-danger',
                line.kind === 'same' && 'text-muted'
              )}
            >
              {line.kind === 'add' ? '+' : line.kind === 'del' ? '−' : ' '}
            </span>
            <span className="whitespace-pre pr-3">{line.text || ' '}</span>
          </div>
        ))}
      </div>
    ) : (
      <div className="grid grid-cols-1 divide-y divide-line sm:grid-cols-2 sm:divide-x sm:divide-y-0">
        <div className="min-w-0 overflow-x-auto">
          <div className="border-b border-line bg-surface-secondary/40 px-3 py-1 font-mono text-caption text-muted">
            {activeEntry ? `${activeEntry.path} (before)` : beforeLabel}
          </div>
          <div className="font-mono text-[calc(12px*var(--fs))] leading-[1.6]">
            {lines
              .filter((l) => l.kind !== 'add')
              .map((line, idx) => (
                <div
                  key={idx}
                  className={cn(
                    'flex min-w-max items-baseline px-2',
                    line.kind === 'del' ? 'bg-danger/[0.10] text-ink' : 'text-ink-soft'
                  )}
                >
                  <span className="w-8 shrink-0 select-none pr-2 text-right text-caption tabular-nums text-muted">
                    {line.oldLine ?? ''}
                  </span>
                  <span className="whitespace-pre pr-3">{line.text || ' '}</span>
                </div>
              ))}
          </div>
        </div>
        <div className="min-w-0 overflow-x-auto">
          <div className="border-b border-line bg-surface-secondary/40 px-3 py-1 font-mono text-caption text-muted">
            {activeEntry ? `${activeEntry.path} (after)` : afterLabel}
          </div>
          <div className="font-mono text-[calc(12px*var(--fs))] leading-[1.6]">
            {lines
              .filter((l) => l.kind !== 'del')
              .map((line, idx) => (
                <div
                  key={idx}
                  className={cn(
                    'flex min-w-max items-baseline px-2',
                    line.kind === 'add' ? 'bg-success/[0.11] text-ink' : 'text-ink-soft'
                  )}
                >
                  <span className="w-8 shrink-0 select-none pr-2 text-right text-caption tabular-nums text-muted">
                    {line.newLine ?? ''}
                  </span>
                  <span className="whitespace-pre pr-3">{line.text || ' '}</span>
                </div>
              ))}
          </div>
        </div>
      </div>
    );

  return (
    <div className="genui-stage overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line bg-surface-secondary/60 px-3 py-1.5">
        <div className="flex items-center gap-2 font-mono text-caption">
          <span className="text-muted">
            {title || (isMultiFile ? `Patch (${multiEntries.length} files)` : 'Diff')}
          </span>
          <span className="text-success">+{totalAdded}</span>
          <span className="text-danger">−{totalRemoved}</span>
        </div>
        <div className="flex items-center gap-1">
          <Button
            size="mini"
            variant="ghost"
            aria-pressed={mode === 'unified'}
            onClick={() => setMode('unified')}
            className={mode === 'unified' ? 'bg-panel text-ink' : undefined}
          >
            Unified
          </Button>
          <Button
            size="mini"
            variant="ghost"
            aria-pressed={mode === 'split'}
            onClick={() => setMode('split')}
            className={mode === 'split' ? 'bg-panel text-ink' : undefined}
          >
            Split
          </Button>
          <Button size="mini" variant="ghost" onClick={copyText}>
            {copied ? <Check /> : <Copy />}
            {copied ? 'Copied' : isMultiFile ? 'Copy .patch' : 'Copy updated'}
          </Button>
          {isMultiFile && (
            <Button size="mini" variant="ghost" onClick={downloadPatch}>
              Download .patch
            </Button>
          )}
        </div>
      </div>

      {isMultiFile ? (
        <div className="flex flex-col md:flex-row">
          <div className="w-full shrink-0 border-b border-line bg-surface-secondary/25 p-1.5 md:w-56 md:border-r md:border-b-0">
            <div className="space-y-0.5">
              {multiEntries.map((entry, idx) => {
                const isSel = idx === safeIdx;
                return (
                  <button
                    key={entry.path}
                    type="button"
                    onClick={() => setActiveFileIdx(idx)}
                    className={cn(
                      'flex w-full items-center justify-between gap-2 rounded px-2 py-1 text-left text-caption transition-colors',
                      isSel ? 'bg-panel font-medium text-ink' : 'text-ink-soft hover:bg-panel/60 hover:text-ink'
                    )}
                  >
                    <span className="flex min-w-0 items-center gap-1.5">
                      <span
                        className={cn(
                          'w-3.5 shrink-0 font-mono text-[11px] font-semibold',
                          entry.status === 'A'
                            ? 'text-success'
                            : entry.status === 'D'
                              ? 'text-danger'
                              : 'text-amber-500'
                        )}
                      >
                        {entry.status}
                      </span>
                      <span className="truncate font-mono">{entry.path}</span>
                    </span>
                    <span className="shrink-0 font-mono text-[11px] text-muted">
                      <span className="text-success">+{entry.diff.added}</span>{' '}
                      <span className="text-danger">−{entry.diff.removed}</span>
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
          <div className="min-w-0 flex-1 overflow-auto">{diffBody}</div>
        </div>
      ) : (
        diffBody
      )}
    </div>
  );
}

interface KatexModuleLike {
  renderToString: (
    tex: string,
    opts?: { displayMode?: boolean; throwOnError?: boolean; strict?: boolean; trust?: boolean }
  ) => string;
}

let katexLoader: Promise<KatexModuleLike | null> | null = null;
let loadedKatex: KatexModuleLike | null = null;

function loadKatex(): Promise<KatexModuleLike | null> {
  if (loadedKatex) return Promise.resolve(loadedKatex);
  katexLoader ||= Promise.all([
    import('katex'),
    import('katex/dist/katex.min.css')
  ])
    .then(([mod]) => {
      const katex = (mod.default || mod) as KatexModuleLike;
      loadedKatex = katex;
      return katex;
    })
    .catch(() => null);
  return katexLoader;
}

export interface GenUIFormulaProps {
  expression: string;
  label?: string;
  display?: boolean;
}

export function GenUIFormula({ expression, label, display = true }: GenUIFormulaProps) {
  const [katex, setKatex] = useState<KatexModuleLike | null>(() => loadedKatex);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (katex) return;
    let alive = true;
    void loadKatex().then((mod) => {
      if (alive && mod) setKatex(mod);
    });
    return () => {
      alive = false;
    };
  }, [katex]);

  const html = useMemo(() => {
    if (!katex || !expression) return null;
    try {
      return katex.renderToString(expression, {
        displayMode: display,
        throwOnError: false,
        strict: false,
        trust: false
      });
    } catch {
      return null;
    }
  }, [katex, expression, display]);

  const copyTex = async () => {
    try {
      await navigator.clipboard.writeText(expression);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      toast.error('Could not copy LaTeX.');
    }
  };

  return (
    <div className="genui-stage overflow-hidden">
      <div className="flex items-center justify-between gap-2 border-b border-line/70 bg-surface-secondary/40 px-3.5 py-1.5">
        <span className="truncate text-caption font-medium text-muted">{label || 'Formula'}</span>
        <Button size="mini" variant="ghost" onClick={copyTex}>
          {copied ? <Check /> : <Copy />}
          {copied ? 'Copied' : 'Copy LaTeX'}
        </Button>
      </div>
      <div className="overflow-x-auto px-4 py-3 text-ink">
        {html ? (
          <div className="text-center" dangerouslySetInnerHTML={{ __html: html }} />
        ) : (
          <code className="block text-center font-mono text-small text-ink">{expression}</code>
        )}
      </div>
    </div>
  );
}

export interface GenUITimelineItem {
  title: string;
  detail?: string;
  time?: string;
  status?: 'done' | 'active' | 'pending' | 'warning' | string;
}

export function GenUITimeline({ items }: { items: GenUITimelineItem[] }) {
  if (!items.length) return null;
  return (
    <ol className="relative grid gap-4 pl-6">
      <span aria-hidden="true" className="absolute bottom-2 left-[7px] top-2 w-px bg-line" />
      {items.map((item, idx) => {
        const status = item.status || 'done';
        const dotClass =
          status === 'active'
            ? 'border-accent bg-accent ring-4 ring-accent-tint'
            : status === 'warning'
              ? 'border-warning bg-warning'
              : status === 'pending'
                ? 'border-line-strong bg-canvas'
                : 'border-success bg-success';
        return (
          <li key={idx} className="relative min-w-0">
            <span
              aria-hidden="true"
              className={cn(
                'absolute -left-6 top-1.5 size-[15px] rounded-full border-2',
                dotClass
              )}
            />
            <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
              <span className="text-small font-semibold text-ink">{item.title}</span>
              {item.time ? (
                <span className="font-mono text-caption tabular-nums text-muted">{item.time}</span>
              ) : null}
            </div>
            {item.detail ? (
              <p className="mt-0.5 text-small leading-relaxed text-ink-soft">{item.detail}</p>
            ) : null}
          </li>
        );
      })}
    </ol>
  );
}

export type GenUIProgressTone = 'accent' | 'success' | 'warning' | 'danger' | string;

const PROGRESS_FILL: Record<string, string> = {
  accent: 'bg-accent',
  success: 'bg-success',
  warning: 'bg-warning',
  danger: 'bg-danger'
};

export interface GenUIProgressProps {
  label: string;
  value: number;
  max?: number;
  detail?: string;
  tone?: GenUIProgressTone;
}

export function GenUIProgress({
  label,
  value,
  max = 100,
  detail,
  tone = 'accent'
}: GenUIProgressProps) {
  const safeMax = max > 0 ? max : 100;
  const pct = Math.max(0, Math.min(100, Math.round((value / safeMax) * 100)));
  const fillClass = PROGRESS_FILL[tone] || PROGRESS_FILL.accent;
  return (
    <div className="grid gap-1.5">
      <div className="flex items-baseline justify-between gap-3">
        <span className="min-w-0 truncate text-small font-medium text-ink">{label}</span>
        <span className="shrink-0 font-mono text-caption tabular-nums text-muted">
          {detail ? `${detail} · ` : ''}
          {pct}%
        </span>
      </div>
      <div
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={safeMax}
        aria-valuenow={value}
        className="h-2 w-full overflow-hidden rounded-full bg-surface-secondary"
      >
        <div
          className={cn(
            'h-full rounded-full transition-[width] duration-300 motion-reduce:transition-none',
            fillClass
          )}
          style={{ width: `${pct}%` }}
        />
      </div>
    </div>
  );
}

export interface GenUIBarListItem {
  label: string;
  value: number;
  detail?: string;
  tone?: GenUIProgressTone;
}

export function GenUIBarList({
  items,
  unit,
  max
}: {
  items: GenUIBarListItem[];
  unit?: string;
  max?: number;
}) {
  if (!items.length) return null;
  const ceiling = max && max > 0 ? max : Math.max(1, ...items.map((item) => Math.max(0, Number(item.value) || 0)));

  return (
    <div className="grid gap-2.5">
      {items.map((item, idx) => {
        const val = Math.max(0, Number(item.value) || 0);
        const pct = Math.max(2, Math.min(100, Math.round((val / ceiling) * 100)));
        const fillClass = PROGRESS_FILL[item.tone || 'accent'] || PROGRESS_FILL.accent;
        return (
          <div key={idx} className="grid gap-1">
            <div className="flex items-baseline justify-between gap-3">
              <div className="flex min-w-0 items-baseline gap-2">
                <span className="truncate text-small font-medium text-ink">{item.label}</span>
                {item.detail ? (
                  <span className="truncate text-caption text-muted">{item.detail}</span>
                ) : null}
              </div>
              <span className="shrink-0 font-mono text-caption font-medium tabular-nums text-ink">
                {val.toLocaleString()}
                {unit ? ` ${unit}` : ''}
              </span>
            </div>
            <div className="h-2 w-full overflow-hidden rounded-full bg-surface-secondary">
              <div
                className={cn(
                  'h-full rounded-full transition-[width] duration-300 motion-reduce:transition-none',
                  fillClass
                )}
                style={{ width: `${pct}%` }}
              />
            </div>
          </div>
        );
      })}
    </div>
  );
}

export interface GenUIAccordionItem {
  title: string;
  body: string;
  badge?: string;
}

export function GenUIAccordion({
  items,
  defaultOpenFirst = false,
  allowMultiple = true
}: {
  items: GenUIAccordionItem[];
  defaultOpenFirst?: boolean;
  allowMultiple?: boolean;
}) {
  const [openSet, setOpenSet] = useState<Set<number>>(() =>
    defaultOpenFirst && items.length > 0 ? new Set([0]) : new Set()
  );

  if (!items.length) return null;

  const toggle = (idx: number) => {
    setOpenSet((prev) => {
      const next = new Set(allowMultiple ? prev : []);
      if (prev.has(idx)) next.delete(idx);
      else next.add(idx);
      return next;
    });
  };

  return (
    <div className="divide-y divide-line overflow-hidden rounded-[10px] border border-line bg-canvas">
      {items.map((item, idx) => {
        const isOpen = openSet.has(idx);
        return (
          <div key={idx}>
            <button
              type="button"
              aria-expanded={isOpen}
              onClick={() => toggle(idx)}
              className="flex w-full items-center justify-between gap-3 px-3.5 py-2.5 text-left transition-colors hover:bg-hover"
            >
              <span className="min-w-0 flex-1 text-small font-medium text-ink">{item.title}</span>
              <span className="flex shrink-0 items-center gap-2">
                {item.badge ? <GenUIBadge label={item.badge} tone="neutral" /> : null}
                <ChevronDown
                  aria-hidden="true"
                  className={cn(
                    'size-4 text-muted transition-transform duration-200',
                    isOpen && 'rotate-180'
                  )}
                />
              </span>
            </button>
            {isOpen ? (
              <div className="border-t border-line/60 bg-surface-secondary/30 px-3.5 py-3">
                <CalloutBody text={item.body} className="text-small leading-relaxed text-ink-soft" />
              </div>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

interface NormalizedTreeNode {
  id: string;
  label: string;
  valueText?: string;
  valueKind?: 'string' | 'number' | 'keyword' | 'muted';
  badge?: string;
  children?: NormalizedTreeNode[];
}

interface TreeBudget {
  remaining: number;
}

function isTreeNodeShape(val: unknown): val is {
  label: string;
  value?: unknown;
  badge?: string;
  children?: unknown[];
} {
  return Boolean(val && typeof val === 'object' && !Array.isArray(val) && 'label' in val);
}

function normalizeTreeData(
  input: unknown,
  label = 'root',
  path = '0',
  depth = 0,
  budget: TreeBudget = { remaining: 300 }
): NormalizedTreeNode[] {
  if (depth > 10 || budget.remaining <= 0) return [];
  budget.remaining -= 1;

  let value = input;
  if (depth === 0 && typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      try {
        value = JSON.parse(trimmed);
      } catch {
        // Keep as plain string
      }
    }
  }

  if (Array.isArray(value)) {
    if (value.every(isTreeNodeShape)) {
      return value.map((item, i) => {
        const nodeId = `${path}.${i}`;
        const children = Array.isArray(item.children)
          ? normalizeTreeData(item.children, '', nodeId, depth + 1, budget)
          : undefined;
        const rawVal = item.value;
        let valueText: string | undefined;
        let valueKind: NormalizedTreeNode['valueKind'];
        if (rawVal !== undefined) {
          if (typeof rawVal === 'string') {
            valueText = `"${rawVal}"`;
            valueKind = 'string';
          } else if (typeof rawVal === 'number') {
            valueText = String(rawVal);
            valueKind = 'number';
          } else if (typeof rawVal === 'boolean' || rawVal === null) {
            valueText = String(rawVal);
            valueKind = 'keyword';
          } else {
            valueText = String(rawVal);
            valueKind = 'muted';
          }
        }
        return {
          id: nodeId,
          label: String(item.label),
          badge: typeof item.badge === 'string' ? item.badge : undefined,
          valueText,
          valueKind,
          children: children && children.length > 0 ? children : undefined
        };
      });
    }
    return value.flatMap((item, i) => normalizeTreeData(item, `[${i}]`, `${path}.${i}`, depth + 1, budget));
  }

  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>);
    if (depth === 0) {
      return entries.flatMap(([k, v], i) => normalizeTreeData(v, k, `${path}.${i}`, depth + 1, budget));
    }
    return [
      {
        id: path,
        label,
        children: entries.flatMap(([k, v], i) => normalizeTreeData(v, k, `${path}.${i}`, depth + 1, budget))
      }
    ];
  }

  let valueText: string;
  let valueKind: NormalizedTreeNode['valueKind'];
  if (typeof value === 'string') {
    valueText = `"${value}"`;
    valueKind = 'string';
  } else if (typeof value === 'number') {
    valueText = String(value);
    valueKind = 'number';
  } else if (typeof value === 'boolean' || value === null) {
    valueText = String(value);
    valueKind = 'keyword';
  } else {
    valueText = String(value ?? '');
    valueKind = 'muted';
  }

  return [{ id: path, label, valueText, valueKind }];
}

function collectBranchIds(nodes: NormalizedTreeNode[], maxDepth = Infinity, depth = 0): string[] {
  const ids: string[] = [];
  if (depth >= maxDepth) return ids;
  for (const node of nodes) {
    if (node.children && node.children.length > 0) {
      ids.push(node.id);
      ids.push(...collectBranchIds(node.children, maxDepth, depth + 1));
    }
  }
  return ids;
}

export interface GenUITreeViewProps {
  data: unknown;
  title?: string;
  defaultExpandDepth?: number;
}

export function GenUITreeView({ data, title, defaultExpandDepth = 2 }: GenUITreeViewProps) {
  const nodes = useMemo(() => normalizeTreeData(data), [data]);
  const [expanded, setExpanded] = useState<Set<string>>(
    () => new Set(collectBranchIds(nodes, defaultExpandDepth))
  );

  const toggleNode = (id: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const renderNodes = (list: NormalizedTreeNode[], depth = 0): ReactNode =>
    list.map((node) => {
      const hasChildren = Boolean(node.children && node.children.length > 0);
      const isOpen = expanded.has(node.id);
      const valueColor =
        node.valueKind === 'string'
          ? 'text-[var(--syn-string)]'
          : node.valueKind === 'number'
            ? 'text-[var(--syn-number)]'
            : node.valueKind === 'keyword'
              ? 'text-[var(--syn-keyword)]'
              : 'text-muted';

      return (
        <div key={node.id}>
          <div
            style={{ paddingLeft: `${depth * 16 + 10}px` }}
            className="flex items-center gap-1.5 rounded-[6px] py-1 pr-2 font-mono text-[calc(12.5px*var(--fs))] hover:bg-hover/60"
          >
            {hasChildren ? (
              <button
                type="button"
                aria-expanded={isOpen}
                onClick={() => toggleNode(node.id)}
                className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
              >
                <ChevronRight
                  aria-hidden="true"
                  className={cn(
                    'size-3.5 shrink-0 text-muted transition-transform',
                    isOpen && 'rotate-90'
                  )}
                />
                <span className="truncate font-medium text-ink">{node.label}</span>
                {node.badge ? <GenUIBadge label={node.badge} tone="neutral" /> : null}
                <span className="text-caption text-muted">({node.children!.length})</span>
              </button>
            ) : (
              <div className="flex min-w-0 flex-1 items-baseline gap-1.5 pl-5">
                <span className="shrink-0 font-medium text-ink">{node.label}:</span>
                {node.valueText !== undefined ? (
                  <span className={cn('min-w-0 break-all', valueColor)}>{node.valueText}</span>
                ) : null}
                {node.badge ? <GenUIBadge label={node.badge} tone="neutral" /> : null}
              </div>
            )}
          </div>
          {hasChildren && isOpen ? renderNodes(node.children!, depth + 1) : null}
        </div>
      );
    });

  return (
    <div className="genui-stage overflow-hidden">
      <div className="flex items-center justify-between gap-2 border-b border-line bg-surface-secondary/50 px-3 py-1.5">
        <span className="truncate font-mono text-caption font-medium text-muted">
          {title || 'Tree'}
        </span>
        <div className="flex items-center gap-1">
          <Button
            size="mini"
            variant="ghost"
            onClick={() => setExpanded(new Set(collectBranchIds(nodes)))}
          >
            Expand all
          </Button>
          <Button size="mini" variant="ghost" onClick={() => setExpanded(new Set())}>
            Collapse all
          </Button>
        </div>
      </div>
      <div className="max-h-80 overflow-auto py-1.5">{renderNodes(nodes)}</div>
    </div>
  );
}

export interface GenUIPlayerProps {
  label?: string;
  value: number;
  min?: number;
  max: number;
  step?: number;
  intervalMs?: number;
  onChange: (value: number) => void;
}

const SPEEDS = [0.5, 1, 2] as const;

export function GenUIPlayer({
  label,
  value,
  min = 0,
  max,
  step = 1,
  intervalMs = 650,
  onChange
}: GenUIPlayerProps) {
  const [playing, setPlaying] = useState(false);
  const [speedIdx, setSpeedIdx] = useState(1);
  const safeStep = step > 0 ? step : 1;
  const safeMax = Math.max(min, max);
  const clamped = Math.max(min, Math.min(safeMax, Number.isFinite(value) ? value : min));
  const totalSteps = Math.max(1, Math.floor((safeMax - min) / safeStep) + 1);
  const currentStep = Math.floor((clamped - min) / safeStep) + 1;
  const speed = SPEEDS[speedIdx];

  const valueRef = useRef(clamped);
  valueRef.current = clamped;
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  useEffect(() => {
    if (!playing) return;
    const delay = Math.max(120, Math.round(intervalMs / speed));
    const timer = window.setInterval(() => {
      const next = valueRef.current + safeStep;
      if (next > safeMax) {
        setPlaying(false);
        return;
      }
      onChangeRef.current(next);
      if (next >= safeMax) {
        setPlaying(false);
      }
    }, delay);
    return () => window.clearInterval(timer);
  }, [playing, speed, intervalMs, safeStep, safeMax]);

  const togglePlay = () => {
    if (playing) {
      setPlaying(false);
      return;
    }
    if (clamped >= safeMax) {
      onChange(min);
    }
    setPlaying(true);
  };

  return (
    <div className="genui-stage grid gap-2.5 px-3.5 py-2.5">
      <div className="flex items-center justify-between gap-2">
        <span className="truncate text-small font-medium text-ink">{label || 'Playback'}</span>
        <div className="flex items-center gap-2">
          <span className="font-mono text-caption tabular-nums text-muted">
            Step {currentStep} / {totalSteps}
          </span>
          <Button
            size="mini"
            variant="ghost"
            aria-label="Playback speed"
            onClick={() => setSpeedIdx((i) => (i + 1) % SPEEDS.length)}
          >
            {speed}×
          </Button>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        <IconButton
          size="sm"
          label="Reset playback"
          disabled={clamped <= min && !playing}
          onClick={() => {
            setPlaying(false);
            onChange(min);
          }}
        >
          <SkipBack className="size-3.5" />
        </IconButton>
        <IconButton
          size="sm"
          label="Previous step"
          disabled={clamped <= min}
          onClick={() => {
            setPlaying(false);
            onChange(Math.max(min, clamped - safeStep));
          }}
        >
          <ChevronLeft className="size-3.5" />
        </IconButton>
        <Button size="xs" variant="primary" onClick={togglePlay}>
          {playing ? <Pause className="size-3.5" /> : <Play className="size-3.5" />}
          {playing ? 'Pause' : 'Play'}
        </Button>
        <IconButton
          size="sm"
          label="Next step"
          disabled={clamped >= safeMax}
          onClick={() => {
            setPlaying(false);
            onChange(Math.min(safeMax, clamped + safeStep));
          }}
        >
          <ChevronRight className="size-3.5" />
        </IconButton>
        <input
          type="range"
          aria-label={label ? `${label} scrubber` : 'Playback scrubber'}
          min={min}
          max={safeMax}
          step={safeStep}
          value={clamped}
          onChange={(e) => {
            setPlaying(false);
            onChange(Number(e.target.value));
          }}
          style={{
            '--slider-pct': `${safeMax > min ? ((clamped - min) / (safeMax - min)) * 100 : 0}%`
          } as React.CSSProperties}
          className="genui-slider min-w-28 flex-1"
        />
      </div>
    </div>
  );
}
