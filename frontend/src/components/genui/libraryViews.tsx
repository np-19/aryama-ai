import { createContext, useEffect, useState } from 'react';
import { useStateField, useTriggerAction, type ComponentRenderProps, type StateField } from '@openuidev/react-lang';
import { ArrowLeft, ArrowRight, Check } from 'lucide-react';
import { toast } from 'sonner';
import { useChatStore } from '../../store/useChatStore';
import { handleTabKeyDown } from '../../lib/tabs';
import { Button } from '../ui/Button';
import { Select } from '../ui/Select';
import { GeneratedIcon } from './GeneratedIcon';
import { GenUIBadge, GenUICallout, GenUIMetric, GenUISlider, GenUIToggle } from './primitives';

export const PanelTitleContext = createContext<string | undefined>(undefined);

export function useThemeDark(): boolean {
  const [isDark, setIsDark] = useState(
    () => typeof document !== 'undefined' && document.documentElement.dataset.theme === 'dark'
  );
  useEffect(() => {
    const observer = new MutationObserver(() => {
      setIsDark(document.documentElement.dataset.theme === 'dark');
    });
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => observer.disconnect();
  }, []);
  return isDark;
}

interface DeckViewProps {
  entries?: Array<[string, string]>;
  isCards?: boolean;
}

export function DeckView({ entries = [], isCards = false }: DeckViewProps) {
  const [index, setIndex] = useState(0);
  const [revealed, setRevealed] = useState(false);
  if (!entries.length) return null;
  const safeIndex = Math.min(index, entries.length - 1);
  const [heading, body] = entries[safeIndex];
  const pct = Math.round(((safeIndex + 1) / entries.length) * 100);

  const go = (next: number) => {
    setIndex(next);
    setRevealed(false);
  };

  return (
    <div className="grid gap-3">
      <div className="flex items-center justify-between gap-2">
        <span className="font-mono text-caption font-medium tracking-[0.06em] text-muted">
          {isCards ? 'CARD' : 'STEP'} {safeIndex + 1} / {entries.length}
        </span>
        <div className="flex gap-1">
          <Button size="xs" variant="outline" aria-label="Previous" disabled={safeIndex === 0} onClick={() => go(safeIndex - 1)}>
            <ArrowLeft className="size-3.5" />
          </Button>
          <Button
            size="xs"
            variant="outline"
            aria-label="Next"
            disabled={safeIndex === entries.length - 1}
            onClick={() => go(safeIndex + 1)}
          >
            <ArrowRight className="size-3.5" />
          </Button>
        </div>
      </div>
      <div className="h-1 w-full overflow-hidden rounded-full bg-surface-secondary">
        <div
          className="h-full rounded-full bg-accent transition-[width] duration-300 motion-reduce:transition-none"
          style={{ width: `${pct}%` }}
        />
      </div>
      <div aria-live="polite" className="genui-stage grid gap-2.5 p-4">
        <div className="text-body font-semibold text-ink">{heading}</div>
        {(!isCards || revealed) && <div className="text-small leading-relaxed text-ink-soft">{body}</div>}
        {isCards && (
          <Button className="justify-self-start" variant="outline" size="sm" onClick={() => setRevealed((v) => !v)}>
            {revealed ? 'Hide answer' : 'Reveal answer'}
          </Button>
        )}
      </div>
    </div>
  );
}

export function ChecklistView({ props: { tasks = [] } }: ComponentRenderProps<{ tasks: string[] }>) {
  const [done, setDone] = useState<number[]>([]);
  const pct = tasks.length ? Math.round((done.length / tasks.length) * 100) : 0;
  const complete = tasks.length > 0 && done.length === tasks.length;

  return (
    <div className="grid gap-3">
      <div className="flex items-center justify-between gap-3">
        <span className="font-mono text-caption font-medium tabular-nums text-muted" role="status">
          {done.length} / {tasks.length} complete
        </span>
        <span className={`font-mono text-caption font-semibold tabular-nums ${complete ? 'text-success' : 'text-muted'}`}>
          {pct}%
        </span>
      </div>
      <div className="h-1.5 w-full overflow-hidden rounded-full bg-surface-secondary">
        <div
          className={`h-full rounded-full transition-[width] duration-300 motion-reduce:transition-none ${
            complete ? 'bg-success' : 'bg-accent'
          }`}
          style={{ width: `${pct}%` }}
        />
      </div>
      <div className="divide-y divide-line/60">
        {tasks.map((task, i) => {
          const checked = done.includes(i);
          return (
            <label
              key={i}
              className="group/item flex cursor-pointer items-start gap-3 rounded-bench px-2 py-2 transition-colors hover:bg-hover"
            >
              <input
                type="checkbox"
                className="peer sr-only"
                checked={checked}
                onChange={(e) => setDone(e.target.checked ? [...done, i] : done.filter((n) => n !== i))}
              />
              <span
                className={`mt-0.5 flex size-[18px] shrink-0 items-center justify-center rounded-[5px] border transition-colors peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-accent ${
                  checked
                    ? 'border-accent bg-accent text-accent-ink'
                    : 'border-line-strong bg-canvas group-hover/item:border-ink'
                }`}
                aria-hidden="true"
              >
                {checked && <Check className="size-3 stroke-[2.5]" />}
              </span>
              <span
                className={`text-small leading-snug transition-colors ${
                  checked ? 'text-muted line-through' : 'font-medium text-ink'
                }`}
              >
                {task}
              </span>
            </label>
          );
        })}
      </div>
    </div>
  );
}

export function SliderView({
  props: { label, min = 0, max = 100, step = 1, value, unit }
}: ComponentRenderProps<{
  label: string;
  min: number;
  max: number;
  step: number;
  value: StateField<number>;
  unit?: string;
}>) {
  const field = useStateField(label, value);
  const num = Number.isFinite(Number(field.value)) ? Number(field.value) : min;
  return (
    <GenUISlider
      label={label}
      min={min}
      max={max}
      step={step}
      value={num}
      unit={unit}
      onChange={(next) => field.setValue(next)}
    />
  );
}

export function ToggleView({
  props: { label, checked }
}: ComponentRenderProps<{ label: string; checked: StateField<boolean> }>) {
  const field = useStateField(label, checked);
  return (
    <GenUIToggle
      label={label}
      checked={Boolean(field.value)}
      onChange={(next) => field.setValue(next)}
    />
  );
}

export function SelectView({
  props: { label, options = [], value }
}: ComponentRenderProps<{ label: string; options: string[]; value: StateField<string> }>) {
  const field = useStateField(label, value);
  const current = String(field.value ?? options[0] ?? '');
  return (
    <div className="grid gap-1.5 text-small">
      <span className="font-medium text-ink">{label}</span>
      <Select
        aria-label={label}
        size="md"
        options={options}
        value={current}
        onChange={(next) => field.setValue(String(next))}
      />
    </div>
  );
}

export function InputView({
  props: { label, placeholder, value }
}: ComponentRenderProps<{ label: string; placeholder: string; value: StateField<string> }>) {
  const field = useStateField(label, value);
  return (
    <label className="grid gap-1.5 text-small">
      <span className="font-medium text-ink">{label}</span>
      <input
        type="text"
        placeholder={placeholder || ''}
        value={String(field.value ?? '')}
        onChange={(e) => field.setValue(e.target.value)}
        className="ui-input-field h-9 w-full px-3 text-small text-ink"
      />
    </label>
  );
}

interface ActionPlanLike {
  type?: string;
  steps?: Array<{ type?: string }>;
  params?: Record<string, unknown>;
}

function normalizeActionArg(raw: unknown): Parameters<ReturnType<typeof useTriggerAction>>[2] {
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    return trimmed
      ? ({ type: 'continue_conversation', params: { message: trimmed } } as unknown as Parameters<ReturnType<typeof useTriggerAction>>[2])
      : undefined;
  }
  if (raw && typeof raw === 'object') {
    return raw as Parameters<ReturnType<typeof useTriggerAction>>[2];
  }
  return undefined;
}

function isChatSendingAction(actionArg: unknown): boolean {
  if (!actionArg || typeof actionArg !== 'object') return true;
  const plan = actionArg as ActionPlanLike;
  if (Array.isArray(plan.steps)) {
    return plan.steps.some((step) => step?.type === 'continue_conversation');
  }
  if (typeof plan.type === 'string') {
    return plan.type === 'continue_conversation';
  }
  return true;
}

export function ActionButtonView({
  props: { label, onClick, icon }
}: ComponentRenderProps<{ label: string; onClick: unknown; icon?: string }>) {
  const triggerAction = useTriggerAction();
  const isStreaming = useChatStore((state) => state.isStreaming);
  const normalizedAction = normalizeActionArg(onClick);
  const sendsChat = isChatSendingAction(normalizedAction);
  const userMessage = typeof onClick === 'string' && onClick.trim() ? onClick.trim() : label;

  return (
    <Button
      size="sm"
      variant="outline"
      disabled={sendsChat && isStreaming}
      onClick={() => {
        void Promise.resolve(triggerAction(userMessage, undefined, normalizedAction)).catch((err: unknown) => {
          toast.error(err instanceof Error ? err.message : 'Action failed.');
        });
      }}
    >
      <GeneratedIcon name={icon} />
      {label}
    </Button>
  );
}

interface TabNode {
  props?: {
    label?: string;
  };
}

export function TabsView({
  props: { tabs = [] },
  renderNode
}: ComponentRenderProps<{ tabs: TabNode[] }>) {
  const [active, setActive] = useState(0);
  if (!tabs.length) return null;
  const safe = Math.min(active, tabs.length - 1);
  const tabIds = tabs.map((_, i) => String(i));
  const idFor = (id: string) => `genui-tab-${id}`;

  return (
    <div className="grid gap-4">
      <div
        role="tablist"
        className="genui-tabs-rail inline-flex w-fit max-w-full flex-nowrap items-center gap-1 overflow-x-auto rounded-[10px] border border-line/80 bg-surface-secondary p-1"
      >
        {tabs.map((tab, i) => {
          const tabLabel = tab?.props?.label || `Tab ${i + 1}`;
          const selected = i === safe;
          return (
            <button
              key={`${tabLabel}-${i}`}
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
              {tabLabel}
            </button>
          );
        })}
      </div>
      <div role="tabpanel" className="grid gap-3.5">
        {renderNode(tabs[safe])}
      </div>
    </div>
  );
}

export function MetricView({
  props
}: ComponentRenderProps<{
  label: string;
  value: string | number;
  detail?: string;
}>) {
  return <GenUIMetric label={props.label} value={props.value} detail={props.detail} />;
}

export function BadgeView({
  props
}: ComponentRenderProps<{
  label: string;
  tone?: 'neutral' | 'accent' | 'success' | 'warning';
}>) {
  return <GenUIBadge label={props.label} tone={props.tone} />;
}

export function CalloutView({
  props
}: ComponentRenderProps<{
  tone: 'info' | 'tip' | 'warning';
  title: string;
  body: string;
}>) {
  return <GenUICallout tone={props.tone} title={props.title} body={props.body} />;
}

export function PanelView({
  props,
  renderNode
}: ComponentRenderProps<{
  title: string;
  items: unknown[];
}>) {
  const types = props.items.map((item) => (item as { typeName?: string } | null)?.typeName);
  const visuals = types.filter((type) => type === 'Chart' || type === 'Diagram' || type === 'ArchitectureFlow');
  const standalone = visuals.length === 1 && types.every(
    (type) => type === visuals[0] || type === 'Text'
  );
  return (
    <section
      aria-label={props.title}
      className={`${standalone ? 'genui-inline' : 'genui-surface overflow-hidden'} min-w-0 [overflow-wrap:anywhere]`}
    >
      <h4 className="genui-title mb-4 text-ink">{props.title}</h4>
      <PanelTitleContext.Provider value={props.title}>
        <div className="grid gap-4">
          {props.items.map((item, i) => (
            <div key={i} className="min-w-0">
              {renderNode(item)}
            </div>
          ))}
        </div>
      </PanelTitleContext.Provider>
    </section>
  );
}
