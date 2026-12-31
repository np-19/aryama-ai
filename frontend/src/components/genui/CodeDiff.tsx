import { useMemo, useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { toast } from 'sonner';
import { cn } from '../../lib/cn';
import { Button } from '../ui/Button';
import { CodeBlock } from '../chat/renderer/CodeBlock';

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
