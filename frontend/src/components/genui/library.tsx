import { createContext, lazy, Suspense, useContext, useEffect, useState } from 'react';
import {
  action,
  createLibrary,
  defineComponent,
  defineFunction,
  reactive,
  useStateField,
  useTriggerAction,
  type ComponentRenderProps,
  type StateField
} from '@openuidev/react-lang';
import { z } from 'zod';
import { ArrowLeft, ArrowRight, Check } from 'lucide-react';
import { toast } from 'sonner';
import { useChatStore } from '../../store/useChatStore';
import { handleTabKeyDown } from '../../lib/tabs';
import { Button } from '../ui/Button';
import { Select } from '../ui/Select';
import { Quiz, type QuizQuestion } from './Quiz';
import Diagram from './Diagram';
import { ArchitectureFlow } from './ArchitectureFlow';
import { GeneratedIcon } from './GeneratedIcon';
import {
  GenUIBadge,
  GenUICallout,
  GenUIMetric,
  GenUISegmented,
  GenUISlider,
  GenUIStepper,
  GenUITable,
  GenUIToggle
} from './primitives';
import {
  GenUIAccordion,
  GenUIBarList,
  GenUICode,
  GenUIDiff,
  GenUIFormula,
  GenUIProgress,
  GenUITimeline,
  GenUITreeView
} from './richPrimitives';
import { GenUIFileWorkspace, GenUIFolderTree } from './filePrimitives';

const Chart = lazy(() => import('./Chart'));

const shortStr = z.string().trim().min(1).max(200);
const longStr = z.string().trim().min(1).max(2400);
const pairList = z.array(z.tuple([shortStr, longStr])).min(1).max(30);

const PanelTitleContext = createContext<string | undefined>(undefined);

function useThemeDark(): boolean {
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

function DeckView({ entries = [], isCards = false }: DeckViewProps) {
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

function ChecklistView({ props: { tasks = [] } }: ComponentRenderProps<{ tasks: string[] }>) {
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

function SliderView({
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

function ToggleView({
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

function SelectView({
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

function InputView({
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

function ActionButtonView({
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

function TabsView({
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

function MetricView({
  props
}: ComponentRenderProps<{
  label: string;
  value: string | number;
  detail?: string;
}>) {
  return <GenUIMetric label={props.label} value={props.value} detail={props.detail} />;
}

function BadgeView({
  props
}: ComponentRenderProps<{
  label: string;
  tone?: 'neutral' | 'accent' | 'success' | 'warning';
}>) {
  return <GenUIBadge label={props.label} tone={props.tone} />;
}

function CalloutView({
  props
}: ComponentRenderProps<{
  tone: 'info' | 'tip' | 'warning';
  title: string;
  body: string;
}>) {
  return <GenUICallout tone={props.tone} title={props.title} body={props.body} />;
}

function PanelView({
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

// Leaf & widget components
const TextComp = defineComponent({
  name: 'Text',
  description: 'Plain text paragraph or reactive label with an optional semantic icon',
  props: z.object({ content: z.union([z.string(), z.number()]), icon: z.string().optional() }),
  component: ({ props }) => {
    const text = String(props.content ?? '');
    return (
      <p className="text-small leading-relaxed text-ink-soft">
        {props.icon && text.trim() ? (
          <span className="inline-flex max-w-full items-center gap-1.5">
            <GeneratedIcon name={props.icon} />
            <span className="min-w-0">{text}</span>
          </span>
        ) : text}
      </p>
    );
  }
});

const MetricComp = defineComponent({
  name: 'Metric',
  description: 'KPI card with label, prominent value, and optional detail',
  props: z.object({
    label: shortStr,
    value: z.union([z.string(), z.number()]),
    detail: z.string().optional()
  }),
  component: MetricView
});

const BadgeComp = defineComponent({
  name: 'Badge',
  description: 'Compact status pill',
  props: z.object({
    label: shortStr,
    tone: z.enum(['neutral', 'accent', 'success', 'warning']).optional()
  }),
  component: BadgeView
});

const CalloutComp = defineComponent({
  name: 'Callout',
  description: 'Highlighted info, tip, or warning note',
  props: z.object({
    tone: z.enum(['info', 'tip', 'warning']),
    title: shortStr,
    body: longStr
  }),
  component: CalloutView
});

const ChartComp = defineComponent({
  name: 'Chart',
  description: 'Interactive ECharts visualization with CSV export and data table toggle',
  props: z.object({
    kind: z.enum([
      'bar',
      'stackedBar',
      'horizontalBar',
      'line',
      'area',
      'stackedArea',
      'pie',
      'donut',
      'scatter',
      'heatmap',
      'radar',
      'funnel',
      'gauge'
    ]),
    labels: z.array(z.union([z.string(), z.number()])).min(1).max(200),
    seriesNames: z.array(shortStr).min(1).max(8),
    values: z.array(z.array(z.number().finite()).min(1).max(200)).min(1).max(8),
    unit: z.string().optional()
  }),
  component: ({ props }) => (
    <Suspense fallback={<div className="py-4 text-small text-muted">Loading chart…</div>}>
      <Chart {...props} labels={props.labels.map(String)} />
    </Suspense>
  )
});

const DiagramComp = defineComponent({
  name: 'Diagram',
  description: 'Theme-aware Mermaid diagram with zoom and PNG export',
  props: z.object({ title: shortStr, source: z.string().trim().min(1).max(12000) }),
  component: ({ props }) => <Diagram {...props} />
});

const ArchitectureFlowComp = defineComponent({
  name: 'ArchitectureFlow',
  description: 'Custom SVG of one end-to-end flow with grouped phases and named handoffs',
  props: z.object({
    phases: z.array(z.tuple([
      z.string().trim().min(1).max(24),
      z.array(z.union([
        z.string().trim().min(1).max(24),
        z.tuple([z.string().trim().min(1).max(24), z.string()])
      ])).min(1).max(4)
    ])).min(2).max(3),
    handoffs: z.array(z.tuple([
      z.string().trim().max(22),
      z.enum(['data', 'event', 'control'])
    ])).max(11)
  }),
  component: function ArchitectureFlowView({ props }) {
    const isDark = useThemeDark();
    return <ArchitectureFlow {...props} isDark={isDark} />;
  }
});

const choiceStr = z.string().trim().min(1).max(600);
const choicesArr = z.array(choiceStr).min(2).max(6);

function resolveQuizAnswer(rawAnswer: unknown, choices: string[]): string | undefined {
  if (typeof rawAnswer === 'number' && Number.isInteger(rawAnswer) && rawAnswer >= 0 && rawAnswer < choices.length) {
    return choices[rawAnswer];
  }
  if (typeof rawAnswer === 'string') {
    const trimmed = rawAnswer.trim();
    return trimmed || undefined;
  }
  return undefined;
}

function extractOneQuestion(entry: unknown): QuizQuestion | null {
  if (!entry) return null;
  if (typeof entry === 'object' && !Array.isArray(entry)) {
    const rec = entry as Record<string, unknown>;
    if (rec.type === 'element' && rec.typeName === 'Quiz' && rec.props && typeof rec.props === 'object') {
      return extractOneQuestion(rec.props);
    }
    if (typeof rec.question === 'string' && Array.isArray(rec.choices)) {
      const question = rec.question.trim();
      const choices = rec.choices.map((c) => String(c ?? '').trim()).filter(Boolean);
      if (!question || choices.length < 2) return null;
      return {
        question,
        choices,
        answer: resolveQuizAnswer(rec.answer, choices),
        explanation: typeof rec.explanation === 'string' && rec.explanation.trim() ? rec.explanation.trim() : undefined
      };
    }
    return null;
  }
  if (Array.isArray(entry) && typeof entry[0] === 'string' && Array.isArray(entry[1])) {
    const question = entry[0].trim();
    const choices = entry[1].map((c) => String(c ?? '').trim()).filter(Boolean);
    if (!question || choices.length < 2) return null;
    return {
      question,
      choices,
      answer: resolveQuizAnswer(entry[2], choices),
      explanation: typeof entry[3] === 'string' && entry[3].trim() ? entry[3].trim() : undefined
    };
  }
  return null;
}

function normalizeQuizQuestions(
  input: unknown,
  extraChoices?: unknown,
  extraAnswer?: unknown,
  extraExplanation?: unknown
): QuizQuestion[] {
  if (typeof input === 'string' && Array.isArray(extraChoices)) {
    const single = extractOneQuestion({
      question: input,
      choices: extraChoices,
      answer: extraAnswer,
      explanation: extraExplanation
    });
    return single ? [single] : [];
  }
  if (Array.isArray(input)) {
    if (typeof input[0] === 'string' && Array.isArray(input[1])) {
      const single = extractOneQuestion(input);
      return single ? [single] : [];
    }
    return input.map(extractOneQuestion).filter((q): q is QuizQuestion => Boolean(q));
  }
  const single = extractOneQuestion(input);
  return single ? [single] : [];
}

const QuizComp = defineComponent({
  name: 'Quiz',
  description: 'Interactive multiple-choice question with immediate feedback',
  props: z.object({
    question: z.union([longStr, z.array(z.any()).min(1).max(10), z.record(z.string(), z.any())]),
    choices: choicesArr.optional(),
    answer: z.union([choiceStr, z.number()]).optional(),
    explanation: longStr.optional()
  }),
  component: function PracticeQuiz({ props }) {
    const title = useContext(PanelTitleContext);
    const questions = normalizeQuizQuestions(props.question, props.choices, props.answer, props.explanation);
    const mode = questions.length > 0 && questions.every((q) => Boolean(q.answer)) ? 'self-check' : 'assessment';
    return <Quiz title={title} questions={questions} mode={mode} />;
  }
});

const AssessmentComp = defineComponent({
  name: 'Assessment',
  description: 'Multiple-choice assessment whose answers are sent to the assistant together',
  props: z.object({
    questions: z.union([z.array(z.any()).min(1).max(20), longStr]),
    choices: choicesArr.optional()
  }),
  component: function Assessment({ props }) {
    const title = useContext(PanelTitleContext);
    const questions = normalizeQuizQuestions(props.questions, props.choices);
    return <Quiz title={title} questions={questions} mode="assessment" />;
  }
});

const FlashcardsComp = defineComponent({
  name: 'Flashcards',
  description: 'Revealable flashcard deck',
  props: z.object({ cards: pairList }),
  component: ({ props }) => <DeckView entries={props.cards} isCards />
});

const StepsComp = defineComponent({
  name: 'Steps',
  description: 'Step-by-step interactive walkthrough',
  props: z.object({ steps: pairList }),
  component: ({ props }) => <DeckView entries={props.steps} />
});

const ChecklistComp = defineComponent({
  name: 'Checklist',
  description: 'Interactive task checklist with progress counter',
  props: z.object({ tasks: z.array(shortStr).min(1).max(30) }),
  component: ChecklistView
});

const SliderComp = defineComponent({
  name: 'Slider',
  description: 'Reactive numeric slider bound to a $var',
  props: z.object({
    label: shortStr,
    min: z.number(),
    max: z.number(),
    step: z.number(),
    value: reactive(z.number()),
    unit: z.string().optional()
  }),
  component: SliderView
});

const ToggleComp = defineComponent({
  name: 'Toggle',
  description: 'Reactive boolean switch bound to a $var',
  props: z.object({
    label: shortStr,
    checked: reactive(z.boolean())
  }),
  component: ToggleView
});

const SelectComp = defineComponent({
  name: 'Select',
  description: 'Reactive dropdown bound to a $var',
  props: z.object({
    label: shortStr,
    options: z.array(shortStr).min(1).max(30),
    value: reactive(z.string())
  }),
  component: SelectView
});

const InputComp = defineComponent({
  name: 'Input',
  description: 'Reactive text input bound to a $var',
  props: z.object({
    label: shortStr,
    placeholder: z.string(),
    value: reactive(z.string())
  }),
  component: InputView
});

const ActionButtonComp = defineComponent({
  name: 'ActionButton',
  description: 'Interactive button triggering @ToAssistant, @Set, or @Reset',
  props: z.object({
    label: shortStr,
    onClick: action(),
    icon: z.string().optional()
  }),
  component: ActionButtonView
});

const ActionBarComp = defineComponent({
  name: 'ActionBar',
  description: 'Horizontal row of action buttons',
  props: z.object({
    buttons: z.array(ActionButtonComp.ref).min(1).max(6)
  }),
  component: ({ props, renderNode }) => (
    <div className="flex flex-wrap items-center gap-2">
      {props.buttons.map((btn, i) => (
        <div key={i}>{renderNode(btn)}</div>
      ))}
    </div>
  )
});

const TableComp = defineComponent({
  name: 'Table',
  description: 'Structured data table with headers and rows',
  props: z.object({
    headers: z.array(shortStr).min(1).max(12),
    rows: z.array(z.array(z.union([z.string(), z.number()])).min(1).max(12)).min(1).max(60)
  }),
  component: ({ props }) => <GenUITable headers={props.headers} rows={props.rows} />
});

function SegmentedView({
  props: { label, options = [], value }
}: ComponentRenderProps<{ label: string; options: string[]; value: StateField<string> }>) {
  const field = useStateField(label, value);
  const current = String(field.value ?? options[0] ?? '');
  return (
    <GenUISegmented
      label={label}
      options={options.map((opt) => ({ value: opt, label: opt }))}
      value={current}
      onChange={(next) => field.setValue(next)}
    />
  );
}

const SegmentedComp = defineComponent({
  name: 'Segmented',
  description: 'Reactive segmented control bound to a $var',
  props: z.object({
    label: shortStr,
    options: z.array(shortStr).min(2).max(8),
    value: reactive(z.string())
  }),
  component: SegmentedView
});

function StepperView({
  props: { label, min = 0, max = 20, step = 1, value }
}: ComponentRenderProps<{ label: string; min: number; max: number; step: number; value: StateField<number> }>) {
  const field = useStateField(label, value);
  const num = Number.isFinite(Number(field.value)) ? Number(field.value) : min;
  return (
    <GenUIStepper
      label={label}
      value={num}
      min={min}
      max={max}
      step={step}
      onChange={(next) => field.setValue(next)}
    />
  );
}

const StepperComp = defineComponent({
  name: 'Stepper',
  description: 'Reactive numeric stepper bound to a $var',
  props: z.object({
    label: shortStr,
    min: z.number(),
    max: z.number(),
    step: z.number(),
    value: reactive(z.number())
  }),
  component: StepperView
});

const CodeComp = defineComponent({
  name: 'Code',
  description: 'Syntax-highlighted, copyable code block (supports reactive string expressions)',
  props: z.object({
    language: shortStr,
    content: z.string().min(1).max(20000),
    title: z.string().optional()
  }),
  component: ({ props }) => <GenUICode language={props.language} code={props.content} title={props.title} />
});

const DiffComp = defineComponent({
  name: 'Diff',
  description: 'Unified or split line diff with copyable updated code',
  props: z.object({
    before: z.string().max(20000),
    after: z.string().max(20000),
    beforeLabel: z.string().optional(),
    afterLabel: z.string().optional()
  }),
  component: ({ props }) => (
    <GenUIDiff
      before={props.before}
      after={props.after}
      beforeLabel={props.beforeLabel}
      afterLabel={props.afterLabel}
    />
  )
});

const FormulaComp = defineComponent({
  name: 'Formula',
  description: 'KaTeX mathematical equation block (supports reactive LaTeX expressions)',
  props: z.object({
    expression: z.string().trim().min(1).max(2000),
    label: z.string().optional()
  }),
  component: ({ props }) => <GenUIFormula expression={props.expression} label={props.label} />
});

const TimelineComp = defineComponent({
  name: 'Timeline',
  description: 'Vertical milestone or event timeline ([title, detail?, time?, status?][])',
  props: z.object({
    items: z.array(z.array(z.string()).min(1).max(4)).min(1).max(25)
  }),
  component: ({ props }) => (
    <GenUITimeline
      items={props.items.map(([title, detail, time, status]) => ({
        title,
        detail: detail || undefined,
        time: time || undefined,
        status: status || 'done'
      }))}
    />
  )
});

const ProgressComp = defineComponent({
  name: 'Progress',
  description: 'Horizontal progress or quota bar',
  props: z.object({
    label: shortStr,
    value: z.number(),
    max: z.number().optional(),
    detail: z.string().optional(),
    tone: z.enum(['accent', 'success', 'warning', 'danger']).optional()
  }),
  component: ({ props }) => (
    <GenUIProgress
      label={props.label}
      value={props.value}
      max={props.max}
      detail={props.detail}
      tone={props.tone}
    />
  )
});

const BarListComp = defineComponent({
  name: 'BarList',
  description: 'Proportional horizontal breakdown bars ([label, value, detail?][])',
  props: z.object({
    items: z.array(z.union([z.tuple([shortStr, z.number()]), z.tuple([shortStr, z.number(), shortStr])])).min(1).max(20),
    unit: z.string().optional()
  }),
  component: ({ props }) => (
    <GenUIBarList
      unit={props.unit}
      items={props.items.map(([label, value, detail]) => ({ label, value, detail }))}
    />
  )
});

const AccordionComp = defineComponent({
  name: 'Accordion',
  description: 'Expandable FAQ or reference sections ([title, body, badge?][])',
  props: z.object({
    items: z.array(z.array(longStr).min(2).max(3)).min(1).max(20),
    defaultOpenFirst: z.boolean().optional()
  }),
  component: ({ props }) => (
    <GenUIAccordion
      defaultOpenFirst={props.defaultOpenFirst}
      items={props.items.map(([title, body, badge]) => ({ title, body, badge }))}
    />
  )
});

const TreeViewComp = defineComponent({
  name: 'TreeView',
  description: 'Expandable hierarchical JSON or folder tree inspector',
  props: z.object({
    data: z.union([z.string(), z.array(z.any()), z.record(z.string(), z.any())]),
    title: z.string().optional()
  }),
  component: ({ props }) => <GenUITreeView data={props.data} title={props.title} />
});

const FileWorkspaceComp = defineComponent({
  name: 'FileWorkspace',
  description: 'Multi-file code & asset explorer with search, preview, and ZIP export (no editor tabs)',
  props: z.object({
    files: z
      .array(
        z.object({
          path: shortStr,
          content: z.string(),
          lang: shortStr.optional(),
          language: shortStr.optional(),
          size: shortStr.optional()
        })
      )
      .min(1)
      .max(40),
    title: shortStr.optional(),
    defaultFile: shortStr.optional()
  }),
  component: ({ props }) => (
    <GenUIFileWorkspace
      files={props.files}
      title={props.title}
      defaultFile={props.defaultFile}
    />
  )
});

const FolderTreeComp = defineComponent({
  name: 'FolderTree',
  description: 'Interactive directory structure tree with Visual and ASCII views, filter, and copy',
  props: z.object({
    entries: z.union([
      z.array(
        z.union([
          shortStr,
          z.object({
            path: shortStr,
            note: shortStr.optional(),
            size: shortStr.optional(),
            kind: z.enum(['file', 'folder']).optional()
          })
        ])
      ),
      z.record(z.string(), z.any())
    ]),
    rootName: shortStr.optional(),
    title: shortStr.optional()
  }),
  component: ({ props }) => (
    <GenUIFolderTree
      entries={props.entries}
      rootName={props.rootName}
      title={props.title}
    />
  )
});

const PatchComp = defineComponent({
  name: 'Patch',
  description: 'Multi-file diff / patch viewer with file rail, unified/split toggle, and .patch export',
  props: z.object({
    files: z
      .array(
        z.object({
          path: shortStr,
          before: z.string(),
          after: z.string(),
          status: z.enum(['M', 'A', 'D', 'modified', 'added', 'deleted']).optional()
        })
      )
      .min(1)
      .max(40),
    title: shortStr.optional()
  }),
  component: ({ props }) => <GenUIDiff files={props.files} title={props.title} />
});

const leafRefs = [
  TextComp.ref,
  MetricComp.ref,
  BadgeComp.ref,
  CalloutComp.ref,
  TableComp.ref,
  CodeComp.ref,
  DiffComp.ref,
  PatchComp.ref,
  FormulaComp.ref,
  TimelineComp.ref,
  ProgressComp.ref,
  BarListComp.ref,
  AccordionComp.ref,
  TreeViewComp.ref,
  FileWorkspaceComp.ref,
  FolderTreeComp.ref,
  ChartComp.ref,
  DiagramComp.ref,
  ArchitectureFlowComp.ref,
  QuizComp.ref,
  AssessmentComp.ref,
  FlashcardsComp.ref,
  StepsComp.ref,
  ChecklistComp.ref,
  SliderComp.ref,
  ToggleComp.ref,
  SelectComp.ref,
  InputComp.ref,
  SegmentedComp.ref,
  StepperComp.ref,
  ActionBarComp.ref
] as const;

const GridComp = defineComponent({
  name: 'Grid',
  description: 'Responsive multi-column grid (2, 3, or 4 columns)',
  props: z.object({
    columns: z.union([z.literal(2), z.literal(3), z.literal(4)]),
    items: z.array(z.union(leafRefs)).min(1).max(12)
  }),
  component: ({ props, renderNode }) => {
    const allMetrics =
      props.items.length > 0 &&
      props.items.every((item) => {
        const node = item as { type?: string } | null;
        return node?.type === 'Metric';
      });
    const useAutoFit = allMetrics || (props.columns === 2 && props.items.length > 4);
    const colsClass = useAutoFit
      ? 'grid-cols-[repeat(auto-fit,minmax(min(100%,175px),1fr))]'
      : props.columns === 4
        ? 'grid-cols-2 sm:grid-cols-4'
        : props.columns === 3
          ? 'grid-cols-1 sm:grid-cols-3'
          : 'grid-cols-1 sm:grid-cols-2';
    return (
      <div className={`grid gap-3 ${colsClass}`}>
        {props.items.map((item, i) => (
          <div key={i} className="min-w-0">{renderNode(item)}</div>
        ))}
      </div>
    );
  }
});

const TabComp = defineComponent({
  name: 'Tab',
  description: 'One tab pane inside Tabs',
  props: z.object({
    label: shortStr,
    items: z.array(z.union([GridComp.ref, ...leafRefs])).min(1).max(8)
  }),
  component: ({ props, renderNode }) => (
    <div className="grid gap-3.5">
      {props.items.map((item, i) => (
        <div key={i} className="min-w-0">
          {renderNode(item)}
        </div>
      ))}
    </div>
  )
});

const TabsComp = defineComponent({
  name: 'Tabs',
  description: 'Tabbed container switching between Tab panes',
  props: z.object({
    tabs: z.array(TabComp.ref).min(1).max(6)
  }),
  component: TabsView
});

const PanelComp = defineComponent({
  name: 'Panel',
  description: 'Top-level titled container for interactive components',
  props: z.object({
    title: shortStr,
    items: z.array(z.union([GridComp.ref, TabsComp.ref, ...leafRefs])).min(1).max(10)
  }),
  component: PanelView
});

// Pure helper functions available inside OpenUI expressions
const currencyFn = defineFunction({
  name: 'Currency',
  description: 'Format a number as currency, e.g. @Currency(1250, "$") -> "$1,250"',
  params: z.object({ amount: z.number(), symbol: z.string().optional() }),
  returns: z.string(),
  fn: ({ amount, symbol = '$' }) => {
    const n = Number(amount);
    if (!Number.isFinite(n)) return `${symbol}0`;
    const formatted = Math.abs(n % 1) < 0.005 ? Math.round(n).toLocaleString() : n.toLocaleString(undefined, { maximumFractionDigits: 2 });
    return `${symbol}${formatted}`;
  }
});

const percentFn = defineFunction({
  name: 'Percent',
  description: 'Format part / total as a percentage, e.g. @Percent(3, 4) -> "75%"',
  params: z.object({ part: z.number(), total: z.number() }),
  returns: z.string(),
  fn: ({ part, total }) => (!total ? '0%' : `${Math.round((part / total) * 100)}%`)
});

export const aryamaOpenUILibrary = createLibrary({
  id: 'aryama-genui',
  root: 'Panel',
  components: [
    PanelComp,
    GridComp,
    TabsComp,
    TabComp,
    CalloutComp,
    TextComp,
    MetricComp,
    BadgeComp,
    TableComp,
    CodeComp,
    DiffComp,
    PatchComp,
    FormulaComp,
    TimelineComp,
    ProgressComp,
    BarListComp,
    AccordionComp,
    TreeViewComp,
    FileWorkspaceComp,
    FolderTreeComp,
    ChartComp,
    DiagramComp,
    ArchitectureFlowComp,
    QuizComp,
    AssessmentComp,
    FlashcardsComp,
    StepsComp,
    ChecklistComp,
    SliderComp,
    ToggleComp,
    SelectComp,
    InputComp,
    SegmentedComp,
    StepperComp,
    ActionBarComp,
    ActionButtonComp
  ],
  functions: [currencyFn, percentFn]
});
