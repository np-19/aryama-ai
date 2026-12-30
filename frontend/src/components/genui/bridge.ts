export const SEND_PROMPT_EVENT = 'aryama:send-prompt';

export interface SendPromptEventDetail {
  prompt: string;
  accepted?: boolean;
}

export function dispatchSendPrompt(text: unknown): boolean {
  const prompt = String(text ?? '').trim();
  if (!prompt || typeof window === 'undefined') return false;
  const detail: SendPromptEventDetail = { prompt };
  window.dispatchEvent(new CustomEvent<SendPromptEventDetail>(SEND_PROMPT_EVENT, { detail }));
  return detail.accepted === true;
}

export function readWidgetState<T = unknown>(
  storageKey: string | null | undefined,
  fallback: T = null as T
): T {
  if (!storageKey || typeof window === 'undefined') return fallback;
  try {
    const raw = sessionStorage.getItem(`aryama.widget.${storageKey}`);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

export function writeWidgetState(storageKey: string | null | undefined, value: unknown): void {
  if (!storageKey || typeof window === 'undefined') return;
  try {
    sessionStorage.setItem(`aryama.widget.${storageKey}`, JSON.stringify(value));
  } catch {
    /* ignore storage quota errors */
  }
}

export type ThemeVizVars = Record<string, string>;

export interface ThemeVizTokens {
  isDark: boolean;
  vars: ThemeVizVars;
}

export interface VizHueSpec {
  name: string;
  bg: string;
  border: string;
  text: string;
  dot: string;
  badgeBg: string;
  badgeText: string;
}

const LIGHT_HUES: VizHueSpec[] = [
  {
    name: 'blue',
    bg: 'rgba(37, 99, 235, 0.08)',
    border: 'rgba(37, 99, 235, 0.20)',
    text: '#1d4ed8',
    dot: '#2563eb',
    badgeBg: 'rgba(37, 99, 235, 0.12)',
    badgeText: '#1e40af'
  },
  {
    name: 'emerald',
    bg: 'rgba(16, 185, 129, 0.09)',
    border: 'rgba(16, 185, 129, 0.22)',
    text: '#047857',
    dot: '#10b981',
    badgeBg: 'rgba(16, 185, 129, 0.14)',
    badgeText: '#065f46'
  },
  {
    name: 'violet',
    bg: 'rgba(139, 92, 246, 0.08)',
    border: 'rgba(139, 92, 246, 0.20)',
    text: '#6d28d9',
    dot: '#8b5cf6',
    badgeBg: 'rgba(139, 92, 246, 0.13)',
    badgeText: '#5b21b6'
  },
  {
    name: 'amber',
    bg: 'rgba(245, 158, 11, 0.10)',
    border: 'rgba(245, 158, 11, 0.24)',
    text: '#b45309',
    dot: '#f59e0b',
    badgeBg: 'rgba(245, 158, 11, 0.16)',
    badgeText: '#92400e'
  },
  {
    name: 'rose',
    bg: 'rgba(244, 63, 94, 0.08)',
    border: 'rgba(244, 63, 94, 0.20)',
    text: '#be123c',
    dot: '#f43f5e',
    badgeBg: 'rgba(244, 63, 94, 0.13)',
    badgeText: '#9f1239'
  },
  {
    name: 'sky',
    bg: 'rgba(6, 182, 212, 0.09)',
    border: 'rgba(6, 182, 212, 0.22)',
    text: '#0e7490',
    dot: '#06b6d4',
    badgeBg: 'rgba(6, 182, 212, 0.14)',
    badgeText: '#155e75'
  }
];

const DARK_HUES: VizHueSpec[] = [
  {
    name: 'blue',
    bg: 'rgba(96, 165, 250, 0.13)',
    border: 'rgba(96, 165, 250, 0.26)',
    text: '#93c5fd',
    dot: '#60a5fa',
    badgeBg: 'rgba(96, 165, 250, 0.20)',
    badgeText: '#dbeafe'
  },
  {
    name: 'emerald',
    bg: 'rgba(52, 211, 153, 0.13)',
    border: 'rgba(52, 211, 153, 0.26)',
    text: '#6ee7b7',
    dot: '#34d399',
    badgeBg: 'rgba(52, 211, 153, 0.20)',
    badgeText: '#d1fae5'
  },
  {
    name: 'violet',
    bg: 'rgba(167, 139, 250, 0.14)',
    border: 'rgba(167, 139, 250, 0.28)',
    text: '#c4b5fd',
    dot: '#a78bfa',
    badgeBg: 'rgba(167, 139, 250, 0.22)',
    badgeText: '#ede9fe'
  },
  {
    name: 'amber',
    bg: 'rgba(251, 191, 36, 0.13)',
    border: 'rgba(251, 191, 36, 0.26)',
    text: '#fcd34d',
    dot: '#fbbf24',
    badgeBg: 'rgba(251, 191, 36, 0.20)',
    badgeText: '#fef3c7'
  },
  {
    name: 'rose',
    bg: 'rgba(251, 113, 133, 0.13)',
    border: 'rgba(251, 113, 133, 0.26)',
    text: '#fda4af',
    dot: '#fb7185',
    badgeBg: 'rgba(251, 113, 133, 0.20)',
    badgeText: '#ffe4e6'
  },
  {
    name: 'sky',
    bg: 'rgba(34, 211, 238, 0.13)',
    border: 'rgba(34, 211, 238, 0.26)',
    text: '#67e8f9',
    dot: '#22d3ee',
    badgeBg: 'rgba(34, 211, 238, 0.20)',
    badgeText: '#cffafe'
  }
];

export function getVizHue(index: number, isDark: boolean): VizHueSpec {
  const list = isDark ? DARK_HUES : LIGHT_HUES;
  const safe = ((Math.trunc(index) % list.length) + list.length) % list.length;
  return list[safe];
}

export function pickSemanticHueIndex(text: string | undefined, fallbackIndex: number): number {
  const source = String(text || '');
  if (/\b(tle|exponential|danger|timeout|fail|critical|2\^n|2ⁿ|overflow)\b/i.test(source)) return 4;
  if (/\b(heavy|slow|caution|warn|cubic|n\^3|n³|high)\b/i.test(source)) return 3;
  if (/\b(n\s*log\s*n|extremely\s*fast|very\s*fast|efficient|quick)\b/i.test(source)) return 5;
  if (/\b(instant|fast|optimal|o\(1\)|o\(n\)(?!\s*log)|good|pass|ready|done)\b/i.test(source)) return 1;
  if (/\b(feasible|linear|moderate|standard|ok|balanced|n\^2|n²)\b/i.test(source)) return 0;
  return fallbackIndex;
}

function isSaturatedColor(hex: string | undefined): boolean {
  if (!hex) return false;
  const m = hex.trim().match(/^#([0-9a-f]{6})$/i);
  if (!m) return false;
  const r = parseInt(m[1].slice(0, 2), 16);
  const g = parseInt(m[1].slice(2, 4), 16);
  const b = parseInt(m[1].slice(4, 6), 16);
  return Math.max(r, g, b) - Math.min(r, g, b) >= 40;
}

export function getChartPalette(isDark: boolean, accent?: string): string[] {
  const base = isDark
    ? ['#60a5fa', '#34d399', '#fbbf24', '#a78bfa', '#fb7185', '#22d3ee', '#fb923c', '#f472b6']
    : ['#2563eb', '#10b981', '#f59e0b', '#8b5cf6', '#f43f5e', '#06b6d4', '#f97316', '#ec4899'];

  if (accent && isSaturatedColor(accent) && !base.some((c) => c.toLowerCase() === accent.trim().toLowerCase())) {
    return [accent.trim(), ...base.slice(0, 7)];
  }
  return base;
}

/**
 * Reads Aryama's active CSS tokens and computes 6 light/dark semantic color ramps
 * (--viz-*) so SVG diagrams, Mermaid, ECharts, and sandboxed HTML artifacts all
 * match the host theme automatically.
 */
export function getThemeVizTokens(): ThemeVizTokens {
  const root = typeof document !== 'undefined' ? document.documentElement : null;
  const style = root ? getComputedStyle(root) : null;
  const read = (name: string, fallback: string): string => style?.getPropertyValue(name).trim() || fallback;
  const isDark = root?.dataset?.theme === 'dark';

  const bg = read('--canvas', isDark ? '#1a1a1a' : '#fcfcfc');
  const surface = read('--genui-surface-bg', isDark ? '#20232b' : '#ffffff');
  const cardBorder = read('--genui-surface-border', isDark ? 'rgba(255, 255, 255, 0.09)' : 'rgba(15, 23, 42, 0.09)');
  const ink = read('--ink', isDark ? '#f2f4f8' : '#20242b');
  const muted = read('--muted', isDark ? '#b8c1cf' : '#535d6b');
  const line = read('--line-strong', isDark ? '#4b5565' : '#b8c2d1');
  const accent = read('--accent', isDark ? '#60a5fa' : '#2563eb');
  const accentFill = read('--accent-fill', accent);
  const accentFillInk = read('--accent-fill-ink', isDark ? '#171717' : '#ffffff');

  const ramps: Record<string, string> = isDark
    ? {
        '--viz-accent-fill': 'rgba(96, 165, 250, 0.22)',
        '--viz-accent-stroke': '#60a5fa',
        '--viz-accent-ink': '#dbeafe',
        '--viz-teal-fill': 'rgba(52, 211, 153, 0.22)',
        '--viz-teal-stroke': '#34d399',
        '--viz-teal-ink': '#d1fae5',
        '--viz-amber-fill': 'rgba(251, 191, 36, 0.22)',
        '--viz-amber-stroke': '#fbbf24',
        '--viz-amber-ink': '#fef3c7',
        '--viz-coral-fill': 'rgba(251, 113, 133, 0.22)',
        '--viz-coral-stroke': '#fb7185',
        '--viz-coral-ink': '#ffe4e6',
        '--viz-purple-fill': 'rgba(167, 139, 250, 0.24)',
        '--viz-purple-stroke': '#a78bfa',
        '--viz-purple-ink': '#ede9fe',
        '--viz-sky-fill': 'rgba(34, 211, 238, 0.22)',
        '--viz-sky-stroke': '#22d3ee',
        '--viz-sky-ink': '#cffafe'
      }
    : {
        '--viz-accent-fill': '#dbeafe',
        '--viz-accent-stroke': '#2563eb',
        '--viz-accent-ink': '#1e3a8a',
        '--viz-teal-fill': '#d1fae5',
        '--viz-teal-stroke': '#10b981',
        '--viz-teal-ink': '#065f46',
        '--viz-amber-fill': '#fef3c7',
        '--viz-amber-stroke': '#f59e0b',
        '--viz-amber-ink': '#78350f',
        '--viz-coral-fill': '#ffe4e6',
        '--viz-coral-stroke': '#f43f5e',
        '--viz-coral-ink': '#881337',
        '--viz-purple-fill': '#ede9fe',
        '--viz-purple-stroke': '#8b5cf6',
        '--viz-purple-ink': '#4c1d95',
        '--viz-sky-fill': '#cffafe',
        '--viz-sky-stroke': '#06b6d4',
        '--viz-sky-ink': '#155e75'
      };

  return {
    isDark,
    vars: {
      '--bg': bg,
      '--panel': surface,
      '--ink': ink,
      '--muted': muted,
      '--line': line,
      '--accent': accent,
      '--accent-fill': accentFill,
      '--accent-fill-ink': accentFillInk,
      '--viz-bg': bg,
      '--viz-surface': surface,
      '--viz-card-bg': surface,
      '--viz-card-border': cardBorder,
      '--viz-ink': ink,
      '--viz-muted': muted,
      '--viz-line': line,
      ...ramps
    }
  };
}
