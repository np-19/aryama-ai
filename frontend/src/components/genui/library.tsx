import { lazy, Suspense, useContext } from 'react';
import {
  action,
  createLibrary,
  defineComponent,
  defineFunction,
  reactive,
  useStateField,
  type ComponentRenderProps,
  type StateField
} from '@openuidev/react-lang';
import { z } from 'zod';
import { Quiz, type QuizQuestion } from './Quiz';
import Diagram from './Diagram';
import { ArchitectureFlow } from './ArchitectureFlow';
import { GeneratedIcon } from './GeneratedIcon';
import { GenUISegmented, GenUIStepper, GenUITable } from './primitives';
import {
  PanelTitleContext,
  useThemeDark,
  DeckView,
  ChecklistView,
  SliderView,
  ToggleView,
  SelectView,
  InputView,
  ActionButtonView,
  TabsView,
  MetricView,
  BadgeView,
  CalloutView,
  PanelView
} from './libraryViews';
import {
  CodeComp,
  DiffComp,
  FormulaComp,
  TimelineComp,
  ProgressComp,
  BarListComp,
  AccordionComp,
  TreeViewComp,
  FileWorkspaceComp,
  FolderTreeComp,
  PatchComp
} from './libraryContent';
import { shortStr, longStr, pairList } from './librarySchemas';

const Chart = lazy(() => import('./Chart'));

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
