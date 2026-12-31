import {
  type WidgetState,
  type WidgetAction,
  type WidgetNodeBase,
  type WidgetNodeData,
  type WidgetRunResult,
  type LegacySequenceData,
  type StreamingWidgetPreview,
  isPlainObject
} from './widgetTypes';
import sandboxHtml from './widget-runner.html?raw';
import executorSource from './widgetExecutor.js?raw';

export {
  type WidgetState,
  type WidgetButtonCallbackAction,
  type WidgetButtonPatchAction,
  type WidgetAction,
  type WidgetSegmentedOption,
  type WidgetNodeBase,
  type WidgetCardNode,
  type WidgetRowNode,
  type WidgetGridNode,
  type WidgetTextNode,
  type WidgetSequenceNode,
  type WidgetMetricNode,
  type WidgetBadgeNode,
  type WidgetCalloutNode,
  type WidgetDividerNode,
  type WidgetSpacerNode,
  type WidgetTableNode,
  type WidgetSliderNode,
  type WidgetToggleNode,
  type WidgetSegmentedNode,
  type WidgetStepperNode,
  type WidgetButtonNode,
  type WidgetSvgNode,
  type WidgetChartNode,
  type WidgetEChartsNode,
  type WidgetInputNode,
  type WidgetSelectNode,
  type WidgetTabPane,
  type WidgetTabsNode,
  type WidgetCodeNode,
  type WidgetDiffNode,
  type WidgetPatchNode,
  type WidgetFilesNode,
  type WidgetFolderTreeNode,
  type WidgetMathNode,
  type WidgetTimelineNode,
  type WidgetProgressNode,
  type WidgetBarsNode,
  type WidgetAccordionNode,
  type WidgetTreeNode,
  type WidgetPlayerNode,
  type KnownWidgetNode,
  type WidgetNodeData,
  type WidgetRunResult,
  type LegacySequenceData,
  type StreamingWidgetPreview
} from './widgetTypes';

/**
 * Singleton sandboxed Widget Runtime (DIL-style).
 *
 * In the browser, mounts ONE hidden `<iframe sandbox="allow-scripts">`
 * which executes user/LLM widget code inside a Web Worker with a 160ms kill-timeout and strict
 * CSP (`default-src 'none'; connect-src 'none'`).
 *
 * All returned UI trees are validated for plain-JSON shape, depth, and node-count before React
 * renders them with native host components.
 */
const PROTOCOL = 'aryama-widget-sandbox';
const MAX_NODES = 240;
const MAX_DEPTH = 14;
const MAX_SOURCE_CHARS = 40_000;
const HOST_TIMEOUT_MS = 1500;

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
  // Only static bundled source goes into the frame. Widgets arrive via postMessage.
  iframe.srcdoc = sandboxHtml.replace('__WIDGET_EXECUTOR__', () =>
    JSON.stringify(executorSource).replaceAll('<', '\\u003c')
  );
  document.body.appendChild(iframe);
  sandboxFrame = iframe;
  return iframe;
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
  if (import.meta.env.MODE === 'test' && typeof Worker === 'undefined') {
    try {
      const execute = new Function(executorSource + '\nreturn executeRequest;')();
      const result: WidgetRunResult = execute({ source: code, state, action });
      const tree = validateWidgetTree(result.tree);
      if (!tree) throw new Error('Widget render() did not return a valid ui.* node.');
      return Promise.resolve({ tree, state: result.state, initialState: result.initialState, handled: result.handled });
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
