import type { EChartsCoreOption } from 'echarts/core';

export type WidgetState = Record<string, unknown>;

export interface WidgetButtonCallbackAction {
  callbackIndex: number;
  label: string;
}

export interface WidgetButtonPatchAction {
  patch: WidgetState;
}

export type WidgetAction = string | WidgetButtonCallbackAction | WidgetButtonPatchAction;

export interface WidgetSegmentedOption {
  value: string;
  label: string;
}

export interface WidgetNodeBase {
  type: string;
  children?: WidgetNodeData[];
}

export interface WidgetCardNode extends WidgetNodeBase {
  type: 'card';
  title?: string;
  subtitle?: string;
  children?: WidgetNodeData[];
}

export interface WidgetRowNode extends WidgetNodeBase {
  type: 'row';
  gap?: number;
  children?: WidgetNodeData[];
}

export interface WidgetGridNode extends WidgetNodeBase {
  type: 'grid';
  cols?: number;
  children?: WidgetNodeData[];
}

export interface WidgetTextNode extends WidgetNodeBase {
  type: 'title' | 'text' | 'caption';
  text?: string;
  icon?: string;
}

export interface WidgetSequenceNode extends WidgetNodeBase {
  type: 'sequence';
  label?: string;
  values: Array<string | number>;
  index?: number;
  checkpoint?: number;
}

export interface WidgetMetricNode extends WidgetNodeBase {
  type: 'metric';
  label?: string;
  value?: string | number;
  detail?: string;
}

export interface WidgetBadgeNode extends WidgetNodeBase {
  type: 'badge';
  label?: string;
  tone?: 'neutral' | 'accent' | 'success' | 'warning' | string;
}

export interface WidgetCalloutNode extends WidgetNodeBase {
  type: 'callout';
  tone?: 'info' | 'tip' | 'warning' | string;
  title?: string;
  body?: string;
}

export interface WidgetDividerNode extends WidgetNodeBase {
  type: 'divider';
}

export interface WidgetSpacerNode extends WidgetNodeBase {
  type: 'spacer';
  size?: number;
}

export interface WidgetTableNode extends WidgetNodeBase {
  type: 'table';
  headers?: string[];
  rows?: Array<Array<string | number>>;
}

export interface WidgetSliderNode extends WidgetNodeBase {
  type: 'slider';
  key: string;
  label?: string;
  min?: number;
  max?: number;
  step?: number;
  unit?: string;
}

export interface WidgetToggleNode extends WidgetNodeBase {
  type: 'toggle';
  key: string;
  label?: string;
}

export interface WidgetSegmentedNode extends WidgetNodeBase {
  type: 'segmented';
  key: string;
  label?: string;
  options?: WidgetSegmentedOption[];
}

export interface WidgetStepperNode extends WidgetNodeBase {
  type: 'stepper';
  key: string;
  label?: string;
  min?: number;
  max?: number;
  step?: number;
}

export interface WidgetButtonNode extends WidgetNodeBase {
  type: 'button';
  label?: string;
  tone?: string;
  action?: string;
  callbackIndex?: number;
  patch?: WidgetState;
  icon?: string;
}

export interface WidgetSvgNode extends WidgetNodeBase {
  type: 'svg';
  viewBox?: string;
  markup?: string;
}

export interface WidgetChartNode extends WidgetNodeBase {
  type: 'chart';
  kind: string;
  labels?: Array<string | number>;
  seriesNames?: string[];
  values?: number[][];
  unit?: string;
}

export interface WidgetEChartsNode extends WidgetNodeBase {
  type: 'echarts';
  option?: EChartsCoreOption;
  height?: number;
}

export interface WidgetInputNode extends WidgetNodeBase {
  type: 'input';
  key: string;
  label?: string;
  placeholder?: string;
}

export interface WidgetSelectNode extends WidgetNodeBase {
  type: 'select';
  key: string;
  label?: string;
  options?: WidgetSegmentedOption[];
}

export interface WidgetTabPane {
  label: string;
  children: WidgetNodeData[];
}

export interface WidgetTabsNode extends WidgetNodeBase {
  type: 'tabs';
  tabs?: WidgetTabPane[];
}

export interface WidgetCodeNode extends WidgetNodeBase {
  type: 'code';
  language?: string;
  content?: string;
  title?: string;
}

export interface WidgetDiffNode extends WidgetNodeBase {
  type: 'diff';
  before?: string;
  after?: string;
  beforeLabel?: string;
  afterLabel?: string;
  files?: Array<{ path: string; before: string; after: string; status?: 'M' | 'A' | 'D' | 'modified' | 'added' | 'deleted' }>;
  title?: string;
}

export interface WidgetPatchNode extends WidgetNodeBase {
  type: 'patch';
  files?: Array<{ path: string; before: string; after: string; status?: 'M' | 'A' | 'D' | 'modified' | 'added' | 'deleted' }>;
  title?: string;
}

export interface WidgetFilesNode extends WidgetNodeBase {
  type: 'files';
  files?: Array<{ path: string; content: string; lang?: string; size?: string }>;
  title?: string;
  defaultFile?: string;
}

export interface WidgetFolderTreeNode extends WidgetNodeBase {
  type: 'folderTree';
  entries?: Array<string | { path: string; note?: string; size?: string; kind?: 'file' | 'folder' }> | Record<string, unknown>;
  rootName?: string;
  title?: string;
}

export interface WidgetMathNode extends WidgetNodeBase {
  type: 'math';
  expression?: string;
  label?: string;
  display?: boolean;
}

export interface WidgetTimelineNode extends WidgetNodeBase {
  type: 'timeline';
  items?: Array<{ title: string; detail?: string; time?: string; status?: string }>;
}

export interface WidgetProgressNode extends WidgetNodeBase {
  type: 'progress';
  label?: string;
  value?: number;
  max?: number;
  detail?: string;
  tone?: string;
}

export interface WidgetBarsNode extends WidgetNodeBase {
  type: 'bars';
  items?: Array<{ label: string; value: number; detail?: string; tone?: string }>;
  unit?: string;
  max?: number;
}

export interface WidgetAccordionNode extends WidgetNodeBase {
  type: 'accordion';
  items?: Array<{ title: string; body: string; badge?: string }>;
  allowMultiple?: boolean;
}

export interface WidgetTreeNode extends WidgetNodeBase {
  type: 'tree';
  data?: unknown;
  title?: string;
}

export interface WidgetPlayerNode extends WidgetNodeBase {
  type: 'player';
  key: string;
  min?: number;
  max?: number;
  step?: number;
  label?: string;
  intervalMs?: number;
}

export type KnownWidgetNode =
  | WidgetCardNode
  | WidgetRowNode
  | WidgetGridNode
  | WidgetTextNode
  | WidgetSequenceNode
  | WidgetMetricNode
  | WidgetBadgeNode
  | WidgetCalloutNode
  | WidgetDividerNode
  | WidgetSpacerNode
  | WidgetTableNode
  | WidgetSliderNode
  | WidgetToggleNode
  | WidgetSegmentedNode
  | WidgetStepperNode
  | WidgetButtonNode
  | WidgetSvgNode
  | WidgetChartNode
  | WidgetEChartsNode
  | WidgetInputNode
  | WidgetSelectNode
  | WidgetTabsNode
  | WidgetCodeNode
  | WidgetDiffNode
  | WidgetPatchNode
  | WidgetFilesNode
  | WidgetFolderTreeNode
  | WidgetMathNode
  | WidgetTimelineNode
  | WidgetProgressNode
  | WidgetBarsNode
  | WidgetAccordionNode
  | WidgetTreeNode
  | WidgetPlayerNode;

export type WidgetNodeData =
  | KnownWidgetNode
  | (WidgetNodeBase & Record<string, unknown>);

export interface WidgetRunResult {
  tree: WidgetNodeData;
  state: WidgetState;
  initialState: WidgetState;
  handled?: boolean;
}

export interface LegacySequenceData {
  values: string[];
  index: number;
  checkpoint: number;
}

export interface StreamingWidgetPreview {
  title: string;
  controls: string[];
  metrics: string[];
  hasSvg: boolean;
  hasChart: boolean;
  hasTable: boolean;
}

export function isPlainObject(val: unknown): val is Record<string, unknown> {
  if (!val || typeof val !== 'object' || Array.isArray(val)) return false;
  const proto = Object.getPrototypeOf(val);
  return proto === Object.prototype || proto === null;
}
