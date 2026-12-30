/**
 * Singleton sandboxed Widget Runtime (DIL-style).
 *
 * In the browser, mounts ONE hidden `<iframe sandbox="allow-scripts" src="/widget-runner.html">`
 * which executes user/LLM widget code inside a Web Worker with a 120ms kill-timeout and strict
 * CSP (`default-src 'none'; connect-src 'none'`).
 *
 * All returned UI trees are validated for plain-JSON shape, depth, and node-count before React
 * renders them with native host components.
 */
import type { EChartsCoreOption } from 'echarts/core';

const PROTOCOL = 'aryama-widget-sandbox';
const MAX_NODES = 240;
const MAX_DEPTH = 14;
const MAX_SOURCE_CHARS = 40_000;
const HOST_TIMEOUT_MS = 1500;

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

interface SandboxRunPayload {
  protocol: typeof PROTOCOL;
  kind: 'run';
  reqId: string;
  source: string;
  state: WidgetState | null;
  action: WidgetAction | null;
}

interface SandboxResponseMessage {
  protocol?: string;
  kind?: string;
  reqId?: string;
  ok?: boolean;
  error?: string;
  tree?: unknown;
  state?: unknown;
  initialState?: unknown;
  handled?: boolean;
}

interface PendingEntry {
  resolve: (value: WidgetRunResult) => void;
  reject: (reason: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

let sandboxFrame: HTMLIFrameElement | null = null;
let sandboxReady = false;
let readyQueue: SandboxRunPayload[] = [];
let reqSeq = 0;
const pending = new Map<string, PendingEntry>();

function isPlainObject(val: unknown): val is Record<string, unknown> {
  if (!val || typeof val !== 'object' || Array.isArray(val)) return false;
  const proto = Object.getPrototypeOf(val);
  return proto === Object.prototype || proto === null;
}

export function validateWidgetTree(
  node: unknown,
  depth = 0,
  budget: { count: number } = { count: MAX_NODES }
): WidgetNodeData | null {
  if (depth > MAX_DEPTH || budget.count <= 0) return null;
  if (!isPlainObject(node) || typeof node.type !== 'string') return null;
  budget.count -= 1;

  const clean: WidgetNodeBase & Record<string, unknown> = { type: node.type };
  for (const [k, v] of Object.entries(node)) {
    if (k === 'type') continue;
    if (k === 'children' && Array.isArray(v)) {
      clean.children = v
        .map((child) => validateWidgetTree(child, depth + 1, budget))
        .filter((child): child is WidgetNodeData => child !== null);
    } else if (k === 'tabs' && Array.isArray(v)) {
      clean.tabs = v
        .filter((tab): tab is Record<string, unknown> => isPlainObject(tab))
        .map((tab) => ({
          label: typeof tab.label === 'string' ? tab.label.slice(0, 120) : 'Tab',
          children: Array.isArray(tab.children)
            ? tab.children
                .map((child) => validateWidgetTree(child, depth + 1, budget))
                .filter((child): child is WidgetNodeData => child !== null)
            : []
        }));
    } else if (typeof v === 'string') {
      clean[k] = v.length > 48_000 ? v.slice(0, 48_000) : v;
    } else if (typeof v === 'number' && Number.isFinite(v)) {
      clean[k] = v;
    } else if (typeof v === 'boolean' || v === null) {
      clean[k] = v;
    } else if (Array.isArray(v) || isPlainObject(v)) {
      try {
        // Ensure plain JSON-serializable data (e.g. table rows, chart values, echarts option).
        const serialized = JSON.stringify(v);
        if (serialized && serialized.length <= 64_000) {
          clean[k] = JSON.parse(serialized) as unknown;
        }
      } catch {
        // Drop non-serializable fields.
      }
    }
  }
  return clean as WidgetNodeData;
}

export const MAX_SEQUENCE_CELLS = 160;

export function readLegacySequence(text: unknown): LegacySequenceData | null {
  if (typeof text !== 'string') return null;
  const row = /^<div style="[^"<>]*white-space:\s*nowrap[^"<>]*">([\s\S]*)<\/div>$/.exec(text.trim());
  if (!row) return null;

  // Recover only the indexed, three-div cell structure emitted by older replies.
  // No attributes or HTML are passed through to the rendered elements.
  const cell = /\s*<div style="[^"<>]*">\s*<div style="([^"<>]*)">([^<>]{1,16})<\/div>\s*<div style="[^"<>]*">\s*(\d+|▲\s*[ij])\s*<\/div>\s*<\/div>/gy;
  const values: string[] = [];
  let index = -1;
  let checkpoint = -1;
  const markup = row[1].trim();
  while (cell.lastIndex < markup.length) {
    const match = cell.exec(markup);
    if (!match || values.length >= MAX_SEQUENCE_CELLS) return null;
    const [, style, value, marker] = match;
    if (marker.startsWith('▲')) {
      if (index !== -1) return null;
      index = values.length;
    } else if (Number(marker) !== values.length) {
      return null;
    }
    if (/\bdashed\b/.test(style)) checkpoint = values.length;
    values.push(value);
  }
  return values.length ? { values, index, checkpoint } : null;
}

function handleSandboxMessage(event: MessageEvent<SandboxResponseMessage>): void {
  const data = event.data;
  if (!data || data.protocol !== PROTOCOL) return;
  if (!sandboxFrame || event.source !== sandboxFrame.contentWindow) return;

  if (data.kind === 'ready') {
    sandboxReady = true;
    const queued = readyQueue;
    readyQueue = [];
    for (const item of queued) {
      sandboxFrame?.contentWindow?.postMessage(item, '*');
    }
    return;
  }

  if (!data.reqId) return;
  const entry = pending.get(data.reqId);
  if (!entry) return;
  pending.delete(data.reqId);
  clearTimeout(entry.timer);

  if (!data.ok) {
    entry.reject(new Error(data.error || 'Widget execution failed.'));
    return;
  }

  const tree = validateWidgetTree(data.tree);
  if (!tree) {
    entry.reject(new Error('Widget render() did not return a valid ui.* node.'));
    return;
  }
  entry.resolve({
    tree,
    state: isPlainObject(data.state) ? data.state : {},
    initialState: isPlainObject(data.initialState) ? data.initialState : {},
    handled: data.handled !== false
  });
}

function ensureSandbox(): HTMLIFrameElement | null {
  if (typeof window === 'undefined' || typeof document === 'undefined') return null;
  if (sandboxFrame && document.body.contains(sandboxFrame)) return sandboxFrame;

  sandboxReady = false;
  window.removeEventListener('message', handleSandboxMessage);
  window.addEventListener('message', handleSandboxMessage);

  const iframe = document.createElement('iframe');
  iframe.hidden = true;
  iframe.setAttribute('sandbox', 'allow-scripts');
  iframe.setAttribute('referrerpolicy', 'no-referrer');
  iframe.setAttribute('tabindex', '-1');
  iframe.title = 'Aryama widget sandbox';
  iframe.src = '/widget-runner.html';
  document.body.appendChild(iframe);
  sandboxFrame = iframe;
  return iframe;
}

interface ButtonCallbackEntry {
  label: string;
  run: (state: WidgetState) => unknown;
}

// Local pure-JS evaluator used ONLY in non-browser/JSDOM test environments where
// sandboxed iframes + Blob Workers do not run.
function createTestUI(buttonCallbacks: ButtonCallbackEntry[]) {
  return {
    card: (title: unknown, children: unknown, subtitle?: unknown) => ({
      type: 'card',
      title: String(title || ''),
      subtitle: subtitle ? String(subtitle) : '',
      children: Array.isArray(children) ? children : []
    }),
    row: (children: unknown, gap?: unknown) => ({
      type: 'row',
      gap: Number(gap) || 12,
      children: Array.isArray(children) ? children : []
    }),
    grid: (cols: unknown, children: unknown) => ({
      type: 'grid',
      cols: Math.max(1, Math.min(4, Number(cols) || 2)),
      children: Array.isArray(children) ? children : []
    }),
    title: (text: unknown) => ({ type: 'title', text: String(text ?? '') }),
    text: (text: unknown, icon?: unknown) => ({
      type: 'text',
      text: String(text ?? ''),
      icon: typeof icon === 'string' ? icon : undefined
    }),
    sequence: (label: unknown, values: unknown, index?: unknown, checkpoint?: unknown) => ({
      type: 'sequence',
      label: String(label ?? ''),
      values: Array.isArray(values) ? values.map(String) : [],
      index,
      checkpoint
    }),
    caption: (text: unknown) => ({ type: 'caption', text: String(text ?? '') }),
    metric: (label: unknown, value: unknown, detail?: unknown) => ({
      type: 'metric',
      label: String(label ?? ''),
      value: String(value ?? ''),
      detail: detail != null ? String(detail) : ''
    }),
    badge: (label: unknown, tone?: unknown) => ({
      type: 'badge',
      label: String(label ?? ''),
      tone: tone ? String(tone) : 'neutral'
    }),
    callout: (tone: unknown, title: unknown, body: unknown) => ({
      type: 'callout',
      tone: String(tone || 'info'),
      title: String(title || ''),
      body: String(body || '')
    }),
    divider: () => ({ type: 'divider' }),
    spacer: (size?: unknown) => ({ type: 'spacer', size: Number(size) || 8 }),
    table: (headers: unknown, rows: unknown) => ({
      type: 'table',
      headers: Array.isArray(headers) ? headers.map(String) : [],
      rows: Array.isArray(rows) ? rows.map((r) => (Array.isArray(r) ? r.map((c) => String(c ?? '')) : [])) : []
    }),
    slider: (key: unknown, label: unknown, min: unknown, max: unknown, step: unknown = 1, unit: unknown = '') => ({
      type: 'slider',
      key: String(key),
      label: String(label || key),
      min: Number(min),
      max: Number(max),
      step: Number(step),
      unit: String(unit || '')
    }),
    toggle: (key: unknown, label: unknown) => ({ type: 'toggle', key: String(key), label: String(label || key) }),
    checkbox: (key: unknown, label: unknown) => ({ type: 'toggle', key: String(key), label: String(label || key) }),
    segmented: (key: unknown, options: unknown, label: unknown = '') => ({
      type: 'segmented',
      key: String(key),
      label: String(label || ''),
      options: Array.isArray(options)
        ? options.map((o) =>
            typeof o === 'object' && o !== null
              ? {
                  value: String((o as { value?: unknown }).value),
                  label: String((o as { label?: unknown; value?: unknown }).label || (o as { value?: unknown }).value)
                }
              : { value: String(o), label: String(o) }
          )
        : []
    }),
    stepper: (key: unknown, label: unknown, min: unknown = 0, max: unknown = 20, step: unknown = 1) => ({
      type: 'stepper',
      key: String(key),
      label: String(label || key),
      min: Number(min),
      max: Number(max),
      step: Number(step)
    }),
    button: (a: unknown, b: unknown = 'reset', c: unknown = 'default', d?: unknown) => {
      const isConfig = isPlainObject(a);
      const label = String((isConfig ? a.label : a) || 'Action');
      const action = isConfig
        ? (a.onClick !== undefined
            ? a.onClick
            : a.handler !== undefined
              ? a.handler
              : a.action !== undefined
                ? a.action
                : a.patch !== undefined
                  ? a.patch
                  : a.state)
        : b;
      const tone = String((isConfig ? a.tone : c) || 'default');
      const icon = isConfig ? a.icon : d;
      const button: {
        type: string;
        label: string;
        tone: string;
        icon?: string;
        callbackIndex?: number;
        patch?: WidgetState;
        action?: string;
      } = { type: 'button', label, tone };
      if (typeof icon === 'string') button.icon = icon;
      if (typeof action === 'function') {
        button.callbackIndex = buttonCallbacks.push({ label: button.label, run: action as (s: WidgetState) => unknown }) - 1;
      } else if (isPlainObject(action)) {
        button.patch = action;
      } else {
        button.action = String(action || 'reset');
      }
      return button;
    },
    svg: (a: unknown, b?: unknown, c?: unknown) => {
      if (typeof a === 'string' && b === undefined) return { type: 'svg', markup: a };
      if (typeof a === 'string' && typeof b === 'string') return { type: 'svg', viewBox: a, markup: b };
      return { type: 'svg', viewBox: `0 0 ${Number(a) || 640} ${Number(b) || 260}`, markup: String(c || '') };
    },
    chart: (kind: unknown, labels: unknown, seriesNames: unknown, values: unknown, unit: unknown = '') => ({
      type: 'chart',
      kind: String(kind || 'bar'),
      labels: labels || [],
      seriesNames: seriesNames || [],
      values: values || [],
      unit: String(unit || '')
    }),
    echarts: (option: unknown, height: unknown = 280) => ({
      type: 'echarts',
      option: option || {},
      height: Number(height) || 280
    }),
    input: (a: unknown, b?: unknown, c?: unknown) => {
      if (isPlainObject(a)) {
        return {
          type: 'input',
          key: String(a.key || a.name || 'text'),
          label: String(a.label || a.key || ''),
          placeholder: a.placeholder != null ? String(a.placeholder) : ''
        };
      }
      return { type: 'input', key: String(a), label: String(b || a), placeholder: c != null ? String(c) : '' };
    },
    select: (a: unknown, b?: unknown, c?: unknown) => {
      const key = isPlainObject(a) ? a.key : a;
      const label = isPlainObject(a) ? a.label : b;
      const options = isPlainObject(a) ? a.options : c;
      return {
        type: 'select',
        key: String(key),
        label: String(label || key),
        options: Array.isArray(options)
          ? options.map((o) =>
              isPlainObject(o)
                ? { value: String(o.value), label: String(o.label || o.value) }
                : { value: String(o), label: String(o) }
            )
          : []
      };
    },
    tabs: (tabs: unknown) => {
      const list = Array.isArray(tabs) ? tabs : [];
      return {
        type: 'tabs',
        tabs: list.map((t, i) => {
          if (Array.isArray(t)) {
            return { label: String(t[0] || `Tab ${i + 1}`), children: Array.isArray(t[1]) ? t[1] : [] };
          }
          if (isPlainObject(t)) {
            return { label: String(t.label || `Tab ${i + 1}`), children: Array.isArray(t.children) ? t.children : [] };
          }
          return { label: `Tab ${i + 1}`, children: [] };
        })
      };
    },
    code: (a: unknown, b?: unknown, c?: unknown) => {
      if (isPlainObject(a)) {
        return {
          type: 'code',
          language: String(a.language || a.lang || 'text'),
          content: String(a.content || a.code || ''),
          title: a.title ? String(a.title) : undefined
        };
      }
      return { type: 'code', language: String(a || 'text'), content: String(b || ''), title: c ? String(c) : undefined };
    },
    diff: (a: unknown, b?: unknown, c?: unknown, d?: unknown) => {
      if (Array.isArray(a) || (isPlainObject(a) && Array.isArray(a.files))) {
        const rawFiles = Array.isArray(a) ? a : (a.files as unknown[]);
        const title = Array.isArray(a) ? (b ? String(b) : undefined) : (a.title ? String(a.title) : undefined);
        return {
          type: 'patch',
          title,
          files: rawFiles.map((f) =>
            isPlainObject(f)
              ? {
                  path: String(f.path || 'file.txt'),
                  before: String(f.before || ''),
                  after: String(f.after || ''),
                  status: f.status ? String(f.status) : undefined
                }
              : { path: 'file.txt', before: '', after: String(f || '') }
          )
        };
      }
      if (isPlainObject(a)) {
        return {
          type: 'diff',
          before: String(a.before || ''),
          after: String(a.after || ''),
          beforeLabel: a.beforeLabel ? String(a.beforeLabel) : undefined,
          afterLabel: a.afterLabel ? String(a.afterLabel) : undefined
        };
      }
      return {
        type: 'diff',
        before: String(a || ''),
        after: String(b || ''),
        beforeLabel: c ? String(c) : undefined,
        afterLabel: d ? String(d) : undefined
      };
    },
    patch: (a: unknown, b?: unknown) => {
      const rawFiles = Array.isArray(a) ? a : (isPlainObject(a) && Array.isArray(a.files) ? a.files : []);
      const title = Array.isArray(a) ? (b ? String(b) : undefined) : (isPlainObject(a) && a.title ? String(a.title) : undefined);
      return {
        type: 'patch',
        title,
        files: rawFiles.map((f) =>
          isPlainObject(f)
            ? {
                path: String(f.path || 'file.txt'),
                before: String(f.before || ''),
                after: String(f.after || ''),
                status: f.status ? String(f.status) : undefined
              }
            : { path: 'file.txt', before: '', after: String(f || '') }
        )
      };
    },
    math: (a: unknown, b?: unknown, c?: unknown) => {
      if (isPlainObject(a)) {
        return {
          type: 'math',
          expression: String(a.expression || a.tex || ''),
          label: a.label ? String(a.label) : undefined,
          display: a.display !== false
        };
      }
      return {
        type: 'math',
        expression: String(a || ''),
        label: b ? String(b) : undefined,
        display: c !== false
      };
    },
    formula: (a: unknown, b?: unknown, c?: unknown): Record<string, unknown> => {
      if (isPlainObject(a)) {
        return {
          type: 'math',
          expression: String(a.expression || a.tex || ''),
          label: a.label ? String(a.label) : undefined,
          display: a.display !== false
        };
      }
      return {
        type: 'math',
        expression: String(a || ''),
        label: b ? String(b) : undefined,
        display: c !== false
      };
    },
    timeline: (items: unknown) => {
      const list = Array.isArray(items) ? items : [];
      return {
        type: 'timeline',
        items: list.map((it) => {
          if (Array.isArray(it)) {
            return {
              title: String(it[0] || ''),
              detail: it[1] ? String(it[1]) : undefined,
              time: it[2] ? String(it[2]) : undefined,
              status: it[3] ? String(it[3]) : 'done'
            };
          }
          if (isPlainObject(it)) {
            return {
              title: String(it.title || ''),
              detail: it.detail ? String(it.detail) : undefined,
              time: it.time ? String(it.time) : undefined,
              status: it.status ? String(it.status) : 'done'
            };
          }
          return { title: String(it || '') };
        })
      };
    },
    progress: (a: unknown, b?: unknown, c?: unknown, d?: unknown, e?: unknown) => {
      if (isPlainObject(a)) {
        return {
          type: 'progress',
          label: String(a.label || ''),
          value: Number(a.value) || 0,
          max: a.max != null ? Number(a.max) : 100,
          detail: a.detail ? String(a.detail) : undefined,
          tone: a.tone ? String(a.tone) : 'accent'
        };
      }
      return {
        type: 'progress',
        label: String(a || ''),
        value: Number(b) || 0,
        max: c != null ? Number(c) : 100,
        detail: d ? String(d) : undefined,
        tone: e ? String(e) : 'accent'
      };
    },
    bars: (items: unknown, unit?: unknown, max?: unknown) => {
      const list = Array.isArray(items) ? items : [];
      return {
        type: 'bars',
        unit: unit ? String(unit) : undefined,
        max: max != null ? Number(max) : undefined,
        items: list.map((it) => {
          if (Array.isArray(it)) {
            return {
              label: String(it[0] || ''),
              value: Number(it[1]) || 0,
              detail: it[2] ? String(it[2]) : undefined,
              tone: it[3] ? String(it[3]) : undefined
            };
          }
          if (isPlainObject(it)) {
            return {
              label: String(it.label || ''),
              value: Number(it.value) || 0,
              detail: it.detail ? String(it.detail) : undefined,
              tone: it.tone ? String(it.tone) : undefined
            };
          }
          return { label: String(it || ''), value: 0 };
        })
      };
    },
    barList: (items: unknown, unit?: unknown, max?: unknown): Record<string, unknown> => {
      const list = Array.isArray(items) ? items : [];
      return {
        type: 'bars',
        unit: unit ? String(unit) : undefined,
        max: max != null ? Number(max) : undefined,
        items: list.map((it) => {
          if (Array.isArray(it)) {
            return {
              label: String(it[0] || ''),
              value: Number(it[1]) || 0,
              detail: it[2] ? String(it[2]) : undefined,
              tone: it[3] ? String(it[3]) : undefined
            };
          }
          if (isPlainObject(it)) {
            return {
              label: String(it.label || ''),
              value: Number(it.value) || 0,
              detail: it.detail ? String(it.detail) : undefined,
              tone: it.tone ? String(it.tone) : undefined
            };
          }
          return { label: String(it || ''), value: 0 };
        })
      };
    },
    accordion: (items: unknown, allowMultiple: unknown = true) => {
      const list = Array.isArray(items) ? items : [];
      return {
        type: 'accordion',
        allowMultiple: allowMultiple !== false,
        items: list.map((it) => {
          if (Array.isArray(it)) {
            return {
              title: String(it[0] || ''),
              body: String(it[1] || ''),
              badge: it[2] ? String(it[2]) : undefined
            };
          }
          if (isPlainObject(it)) {
            return {
              title: String(it.title || ''),
              body: String(it.body || ''),
              badge: it.badge ? String(it.badge) : undefined
            };
          }
          return { title: String(it || ''), body: '' };
        })
      };
    },
    tree: (data: unknown, title?: unknown) => {
      if (isPlainObject(data) && 'data' in data && title === undefined && Object.keys(data).length <= 2) {
        return { type: 'tree', data: data.data, title: data.title ? String(data.title) : undefined };
      }
      return { type: 'tree', data, title: title ? String(title) : undefined };
    },
    player: (a: unknown, b?: unknown, c?: unknown, d?: unknown, e?: unknown, f?: unknown) => {
      if (isPlainObject(a)) {
        return {
          type: 'player',
          key: String(a.key || 'step'),
          min: a.min != null ? Number(a.min) : 0,
          max: Number(a.max) || 0,
          step: a.step != null ? Number(a.step) : 1,
          label: a.label ? String(a.label) : undefined,
          intervalMs: a.intervalMs != null ? Number(a.intervalMs) : undefined
        };
      }
      return {
        type: 'player',
        key: String(a || 'step'),
        max: Number(b) || 0,
        label: c ? String(c) : undefined,
        intervalMs: d != null ? Number(d) : undefined,
        min: e != null ? Number(e) : 0,
        step: f != null ? Number(f) : 1
      };
    },
    files: (a: unknown, b?: unknown) => {
      const rawFiles = Array.isArray(a) ? a : (isPlainObject(a) && Array.isArray(a.files) ? a.files : []);
      const title = Array.isArray(a) ? (b ? String(b) : undefined) : (isPlainObject(a) && a.title ? String(a.title) : undefined);
      const defaultFile = isPlainObject(a) && !Array.isArray(a) && a.defaultFile ? String(a.defaultFile) : undefined;
      return {
        type: 'files',
        title,
        defaultFile,
        files: rawFiles.map((f) =>
          isPlainObject(f)
            ? {
                path: String(f.path || 'untitled.txt'),
                content: String(f.content || ''),
                lang: f.lang ? String(f.lang) : (f.language ? String(f.language) : undefined),
                size: f.size ? String(f.size) : undefined
              }
            : { path: 'untitled.txt', content: String(f || '') }
        )
      };
    },
    folderTree: (a: unknown, b?: unknown, c?: unknown) => {
      if (isPlainObject(a) && 'entries' in a) {
        return {
          type: 'folderTree',
          entries: a.entries,
          rootName: a.rootName ? String(a.rootName) : undefined,
          title: a.title ? String(a.title) : undefined
        };
      }
      return {
        type: 'folderTree',
        entries: a,
        rootName: b ? String(b) : undefined,
        title: c ? String(c) : undefined
      };
    }
  };
}

interface EvaluatedWidgetModule {
  state?: unknown;
  render?: ((state: WidgetState, ui: ReturnType<typeof createTestUI>) => unknown) | null;
  onAction?: ((action: string, state: WidgetState, baseState: WidgetState) => unknown) | null;
}

function runInTestFallback(
  source: string,
  state: WidgetState | null,
  action: WidgetAction | null
): WidgetRunResult {
  const normalized = String(source || '')
    .replace(/^\s*export\s+default\s+/gm, 'const __defaultExport = ')
    .replace(/^\s*export\s+(const|let|var|function)\s+/gm, '$1 ');
  const body =
    normalized +
    `\n;return {
      state: typeof state !== 'undefined' ? state : (typeof initialState !== 'undefined' ? initialState : (typeof __defaultExport === 'object' && __defaultExport && __defaultExport.state ? __defaultExport.state : {})),
      render: typeof render === 'function' ? render : (typeof __defaultExport === 'function' ? __defaultExport : (typeof __defaultExport === 'object' && __defaultExport && typeof __defaultExport.render === 'function' ? __defaultExport.render : null)),
      onAction: typeof onAction === 'function' ? onAction : (typeof handleAction === 'function' ? handleAction : (typeof onClick === 'function' ? onClick : (typeof __defaultExport === 'object' && __defaultExport ? (__defaultExport.onAction || __defaultExport.handleAction || __defaultExport.onClick || null) : null)))
    };`;
  const evaluator = new Function('Math', body) as (math: Math) => EvaluatedWidgetModule;
  const mod = evaluator(Math);
  if (!mod || typeof mod.render !== 'function') {
    throw new Error('Widget must define a render(state, ui) function.');
  }
  const baseState: WidgetState = isPlainObject(mod.state) ? (JSON.parse(JSON.stringify(mod.state)) as WidgetState) : {};
  let currentState: WidgetState = isPlainObject(state)
    ? { ...baseState, ...state }
    : (JSON.parse(JSON.stringify(baseState)) as WidgetState);
  let handled = true;
  const buttonCallbacks: ButtonCallbackEntry[] = [];
  const ui = createTestUI(buttonCallbacks);
  if (isPlainObject(action) && 'patch' in action && isPlainObject(action.patch)) {
    currentState = { ...currentState, ...action.patch };
    handled = true;
  } else if (isPlainObject(action) && 'callbackIndex' in action && typeof action.callbackIndex === 'number') {
    const draft: WidgetState = { ...currentState };
    if (isPlainObject(mod.state)) Object.assign(mod.state, currentState);
    mod.render(draft, ui);
    const callback = buttonCallbacks[action.callbackIndex];
    if (!callback || (callback.label !== action.label && typeof callback.run !== 'function')) {
      throw new Error('Widget button is no longer available.');
    }
    const before = JSON.stringify(draft);
    const beforeModState = isPlainObject(mod.state) ? JSON.stringify(mod.state) : null;
    const updated = callback.run(draft);
    if (isPlainObject(updated)) currentState = updated;
    else if (JSON.stringify(draft) !== before) currentState = draft;
    else if (isPlainObject(mod.state) && JSON.stringify(mod.state) !== beforeModState) {
      currentState = { ...draft, ...(mod.state as WidgetState) };
    }
    buttonCallbacks.length = 0;
    handled = true;
  } else if (typeof action === 'string' && action) {
    const draft: WidgetState = { ...currentState };
    if (isPlainObject(mod.state)) Object.assign(mod.state, currentState);
    const before = JSON.stringify(draft);
    const beforeModState = isPlainObject(mod.state) ? JSON.stringify(mod.state) : null;
    if (typeof mod.onAction === 'function') {
      const next = mod.onAction(action, draft, JSON.parse(JSON.stringify(baseState)) as WidgetState);
      if (isPlainObject(next)) {
        currentState = next;
        handled = true;
      } else if (JSON.stringify(draft) !== before) {
        currentState = draft;
        handled = true;
      } else if (isPlainObject(mod.state) && JSON.stringify(mod.state) !== beforeModState) {
        currentState = { ...draft, ...(mod.state as WidgetState) };
        handled = true;
      } else if (action.toLowerCase() === 'reset') {
        currentState = JSON.parse(JSON.stringify(baseState)) as WidgetState;
        handled = true;
      } else {
        handled = true;
      }
    } else if (action.toLowerCase() === 'reset') {
      currentState = JSON.parse(JSON.stringify(baseState)) as WidgetState;
      handled = true;
    } else {
      handled = false;
    }
  }
  const tree = validateWidgetTree(mod.render(currentState, ui));
  if (!tree) throw new Error('Widget render() did not return a valid ui.* node.');
  return { tree, state: currentState, initialState: baseState, handled };
}

export function runWidget(
  source: string,
  state: WidgetState | null = null,
  action: WidgetAction | null = null
): Promise<WidgetRunResult> {
  const code = String(source || '');
  if (!code.trim()) return Promise.reject(new Error('Widget code is empty.'));
  if (code.length > MAX_SOURCE_CHARS) {
    return Promise.reject(new Error(`Widget code exceeds ${MAX_SOURCE_CHARS} characters.`));
  }

  // Use test fallback only in headless JSDOM/Vitest where Worker is unavailable.
  if (typeof Worker === 'undefined') {
    try {
      return Promise.resolve(runInTestFallback(code, state, action));
    } catch (err) {
      return Promise.reject(err instanceof Error ? err : new Error(String(err)));
    }
  }

  const iframe = ensureSandbox();
  if (!iframe) return Promise.reject(new Error('Widget sandbox is unavailable.'));

  const reqId = `w-${++reqSeq}`;
  const payload: SandboxRunPayload = {
    protocol: PROTOCOL,
    kind: 'run',
    reqId,
    source: code,
    state,
    action
  };

  return new Promise<WidgetRunResult>((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(reqId);
      const qIdx = readyQueue.findIndex((item) => item.reqId === reqId);
      if (qIdx !== -1) readyQueue.splice(qIdx, 1);
      reject(new Error('Widget sandbox did not respond in time.'));
    }, HOST_TIMEOUT_MS);

    pending.set(reqId, { resolve, reject, timer });

    if (sandboxReady && iframe.contentWindow) {
      iframe.contentWindow.postMessage(payload, '*');
    } else {
      readyQueue.push(payload);
    }
  });
}

/**
 * Extracts progressive metadata from an in-progress streamed ```widget block
 * so the UI shows a live native card preview while the LLM is still typing.
 */
export function extractStreamingWidgetPreview(rawSource: string): StreamingWidgetPreview {
  const src = String(rawSource || '');
  const cardMatch = src.match(/ui\.card\(\s*["'`]([^"'`]{1,100})["'`]/);
  const titleMatch = src.match(/ui\.title\(\s*["'`]([^"'`]{1,100})["'`]/);
  const title = cardMatch?.[1] || titleMatch?.[1] || 'Interactive widget';

  const controls: string[] = [];
  const sliderRe = /ui\.(?:slider|stepper|toggle|checkbox|segmented)\(\s*["'`][^"'`]+["'`]\s*,\s*["'`]([^"'`]{1,60})["'`]/g;
  let m: RegExpExecArray | null;
  while ((m = sliderRe.exec(src)) !== null && controls.length < 6) {
    controls.push(m[1]);
  }

  const metrics: string[] = [];
  const metricRe = /ui\.metric\(\s*["'`]([^"'`]{1,50})["'`]/g;
  while ((m = metricRe.exec(src)) !== null && metrics.length < 4) {
    metrics.push(m[1]);
  }

  const hasSvg = /ui\.svg\(/.test(src);
  const hasChart = /ui\.(?:chart|echarts)\(/.test(src);
  const hasTable = /ui\.table\(/.test(src);

  return { title, controls, metrics, hasSvg, hasChart, hasTable };
}
