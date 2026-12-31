import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, ChevronLeft, ChevronRight, Copy, Pause, Play, SkipBack } from 'lucide-react';
import { toast } from 'sonner';
import { cn } from '../../lib/cn';
import { Button } from '../ui/Button';
import { IconButton } from '../ui/IconButton';
import { CalloutBody } from './CalloutBody';
import { GenUIBadge } from './primitives';

export {
  type GenUICodeProps,
  GenUICode,
  type DiffFileEntry,
  type GenUIDiffProps,
  GenUIDiff
} from './CodeDiff';
export { type GenUITreeViewProps, GenUITreeView } from './TreeView';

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
