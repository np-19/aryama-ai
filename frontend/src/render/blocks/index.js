import { ChartBlock } from './ChartBlock';
import { CompareBlock } from './CompareBlock';
import { PlainTableBlock } from './PlainTableBlock';
import { StatsBlock } from './StatsBlock';
import { TimelineBlock } from './TimelineBlock';

// Block kind → React component({model, source, seg, streaming}). The component
// renders its own BlockFrame so it can add block-specific actions (TABLE/CHART …).
// TEMPORARY: choices and form use PlainTableBlock until Task 5 registers their
// real renderers; delete PlainTableBlock then.
export const BLOCK_RENDERERS = {
  chart: ChartBlock,
  compare: CompareBlock,
  stats: StatsBlock,
  timeline: TimelineBlock,
  choices: PlainTableBlock,
  form: PlainTableBlock,
};
