import { lazy } from 'react';
import { ChartBlock } from './ChartBlock';
import { ChoicesBlock } from './ChoicesBlock';
import { CompareBlock } from './CompareBlock';
import { FormBlock } from './FormBlock';
import { StatsBlock } from './StatsBlock';
import { TimelineBlock } from './TimelineBlock';
import { UiBlock } from './UiBlock';
import { MermaidBlock } from './MermaidBlock';
import { AppBlock } from './AppBlock';
import { DiffBlock } from './DiffBlock';

// Block kind → React component({model, source, seg, streaming}). The component
// renders its own BlockFrame so it can add block-specific actions (TABLE/CHART …).
// Interactive kinds (choices, form, ui, app) also get `interaction` (see MessageContent).
export const BLOCK_RENDERERS = {
  chart: ChartBlock,
  compare: CompareBlock,
  stats: StatsBlock,
  timeline: TimelineBlock,
  choices: ChoicesBlock,
  form: FormBlock,
  ui: UiBlock,
  diagram: lazy(() => import('./NativeDiagramBlock').then((m) => ({ default: m.NativeDiagramBlock }))),
  mermaid: MermaidBlock,
  // DOMPurify loads with the first drawing.
  svg: lazy(() => import('./SvgBlock').then((m) => ({ default: m.SvgBlock }))),
  app: AppBlock,
  diff: DiffBlock,
  // The syntax highlighter loads with the first files block.
  files: lazy(() => import('./FilesBlock').then((m) => ({ default: m.FilesBlock }))),
};
