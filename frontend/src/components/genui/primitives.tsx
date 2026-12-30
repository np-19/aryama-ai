import { type CSSProperties, type ReactNode, useId } from 'react';
import { AlertTriangle, Info, Lightbulb, Minus, Plus } from 'lucide-react';
import { cn } from '../../lib/cn';
import { ToggleSwitch } from '../ui/ToggleSwitch';
import { CalloutBody } from './CalloutBody';

export interface GenUIMetricProps {
  label: string;
  value: string | number;
  detail?: string;
}

export function GenUIMetric({ label, value, detail }: GenUIMetricProps) {
  return (
    <div className="genui-metric">
      <div className="min-w-0 text-caption font-medium leading-snug text-muted">{label}</div>
      <div className="mt-1 text-figure font-semibold leading-tight tracking-[-0.02em] tabular-nums text-ink">
        {String(value ?? '')}
      </div>
      {detail ? (
        <div className="mt-1 text-caption leading-snug text-muted">{detail}</div>
      ) : null}
    </div>
  );
}

export type GenUIBadgeTone = 'neutral' | 'accent' | 'success' | 'warning' | string;

const BADGE_TONES: Record<string, string> = {
  neutral: 'border-line bg-surface-secondary/80 text-muted',
  accent: 'border-accent/25 bg-accent-tint text-accent',
  success: 'border-success/25 bg-success/10 text-success',
  warning: 'border-warning/30 bg-warning/10 text-warning'
};

export function GenUIBadge({ label, tone = 'neutral' }: { label: string; tone?: GenUIBadgeTone }) {
  const toneClass = BADGE_TONES[tone] || BADGE_TONES.neutral;
  return (
    <span
      className={cn(
        'inline-flex items-center rounded-full border px-2.5 py-0.5 text-caption font-medium',
        toneClass
      )}
    >
      {label}
    </span>
  );
}

export interface GenUICalloutProps {
  tone?: 'info' | 'tip' | 'warning' | string;
  title?: string;
  body?: string;
}

export function GenUICallout({ tone = 'info', title, body }: GenUICalloutProps) {
  const isTip = tone === 'tip';
  const isWarn = tone === 'warning';
  const Icon = isTip ? Lightbulb : isWarn ? AlertTriangle : Info;
  const containerTone = isTip
    ? 'border-success/25 bg-success/[0.06]'
    : isWarn
      ? 'border-warning/30 bg-warning/[0.07]'
      : 'border-line bg-surface-secondary/50';
  const iconTone = isTip ? 'text-success' : isWarn ? 'text-warning' : 'text-muted';

  return (
    <div className={cn('flex items-start gap-3 rounded-[12px] border px-3.5 py-3 text-small', containerTone)}>
      <Icon className={cn('mt-0.5 size-4 shrink-0', iconTone)} aria-hidden="true" />
      <div className="min-w-0 flex-1">
        {title ? <div className="font-semibold text-ink">{title}</div> : null}
        {typeof body === 'string' && body ? (
          <CalloutBody text={body} className="mt-0.5 leading-relaxed text-ink-soft" />
        ) : null}
      </div>
    </div>
  );
}

export interface GenUISliderProps {
  label: string;
  min: number;
  max: number;
  step: number;
  value: number;
  unit?: string;
  onChange: (value: number) => void;
}

export function GenUISlider({ label, min, max, step, value, unit, onChange }: GenUISliderProps) {
  const pct = max > min ? Math.max(0, Math.min(100, ((value - min) / (max - min)) * 100)) : 0;
  return (
    <label className="grid gap-1 py-1">
      <div className="flex items-center justify-between gap-3">
        <span className="text-small font-medium text-ink">{label}</span>
        <span className="text-right font-mono text-caption font-medium tabular-nums text-muted">
          {value}
          {unit ? ` ${unit}` : ''}
        </span>
      </div>
      <input
        type="range"
        aria-label={label}
        min={min}
        max={max}
        step={step || 1}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        style={{ '--slider-pct': `${pct}%` } as CSSProperties}
        className="genui-slider"
      />
    </label>
  );
}

export interface GenUIToggleProps {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}

export function GenUIToggle({ label, checked, onChange }: GenUIToggleProps) {
  const id = useId();
  return <ToggleSwitch id={id} label={label} checked={checked} onChange={onChange} />;
}

export interface GenUISegmentedOption {
  value: string;
  label: string;
}

export interface GenUISegmentedProps {
  label?: string;
  options: GenUISegmentedOption[];
  value: string;
  onChange: (value: string) => void;
}

export function GenUISegmented({ label, options, value, onChange }: GenUISegmentedProps) {
  return (
    <div className="grid gap-1.5">
      {label ? <span className="text-small font-medium text-ink">{label}</span> : null}
      <div
        role="group"
        aria-label={label || undefined}
        className="inline-flex w-fit max-w-full flex-wrap gap-1 rounded-[10px] border border-line/80 bg-surface-secondary p-1"
      >
        {options.map((opt) => {
          const active = value === opt.value;
          return (
            <button
              key={opt.value}
              type="button"
              aria-pressed={active}
              onClick={() => onChange(opt.value)}
              className={cn(
                'rounded-[7px] px-3 py-1.5 text-small transition-colors',
                active
                  ? 'bg-accent-fill font-medium text-accent-fill-ink shadow-xs'
                  : 'text-muted hover:bg-hover hover:text-ink'
              )}
            >
              {opt.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}

export interface GenUIStepperProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  onChange: (value: number) => void;
}

export function GenUIStepper({ label, value, min, max, step, onChange }: GenUIStepperProps) {
  return (
    <div className="flex items-center justify-between gap-3 py-0.5">
      <span className="text-small font-medium text-ink">{label}</span>
      <div className="inline-flex items-center gap-0.5 rounded-bench border border-line bg-canvas p-0.5">
        <button
          type="button"
          aria-label={`Decrease ${label}`}
          disabled={value <= min}
          onClick={() => onChange(Math.max(min, value - step))}
          className="flex size-7 items-center justify-center rounded-[6px] text-ink transition-colors hover:bg-hover disabled:opacity-35"
        >
          <Minus className="size-3.5" aria-hidden="true" />
        </button>
        <span className="min-w-[2.75ch] text-center font-mono text-small font-semibold tabular-nums text-ink">
          {value}
        </span>
        <button
          type="button"
          aria-label={`Increase ${label}`}
          disabled={value >= max}
          onClick={() => onChange(Math.min(max, value + step))}
          className="flex size-7 items-center justify-center rounded-[6px] text-ink transition-colors hover:bg-hover disabled:opacity-35"
        >
          <Plus className="size-3.5" aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}

export interface GenUITableProps {
  headers?: ReactNode[];
  rows: ReactNode[][];
  maxHeightClass?: string;
  firstColumnHeader?: boolean;
}

export function GenUITable({
  headers,
  rows,
  maxHeightClass,
  firstColumnHeader = false
}: GenUITableProps) {
  return (
    <div className={cn('genui-stage overflow-x-auto', maxHeightClass)}>
      <table className="w-full text-left text-small tabular-nums">
        {headers && headers.length > 0 ? (
          <thead className="border-b border-line bg-surface-secondary/50">
            <tr>
              {headers.map((h, i) => (
                <th key={i} className="px-3.5 py-2.5 text-caption font-medium text-muted">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
        ) : null}
        <tbody className="divide-y divide-line/60">
          {rows.map((row, rIdx) => (
            <tr key={rIdx} className="transition-colors hover:bg-hover/50">
              {row.map((cell, cIdx) =>
                firstColumnHeader && cIdx === 0 ? (
                  <th key={cIdx} scope="row" className="px-3.5 py-2 font-medium text-ink">
                    {cell}
                  </th>
                ) : (
                  <td
                    key={cIdx}
                    className={cn('px-3.5 py-2', cIdx === 0 ? 'font-medium text-ink' : 'text-ink-soft')}
                  >
                    {cell}
                  </td>
                )
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
