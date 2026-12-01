import { PlainTableBlock } from './PlainTableBlock';

// Block kind → React component({model, source, seg, streaming}). The component
// renders its own BlockFrame so it can add block-specific actions (TABLE/CHART …).
// TEMPORARY: every kind uses PlainTableBlock until Task 4 (display blocks) and
// Task 5 (choices, form) register their real renderers.
export const BLOCK_RENDERERS = {
  chart: PlainTableBlock,
  compare: PlainTableBlock,
  stats: PlainTableBlock,
  timeline: PlainTableBlock,
  choices: PlainTableBlock,
  form: PlainTableBlock,
};
