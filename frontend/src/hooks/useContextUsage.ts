import { useMemo } from 'react';
import type { ModelSpec } from '../types/api';
import type { NormalizedTurnUsage } from '../lib/inspector';

export interface ContextUsageSummary {
  contextTokens: number;
  contextWindow: number;
  hasEstimated: boolean;
  pct: number;
}

export interface MessageWithUsage {
  usage?: NormalizedTurnUsage | null;
}

/**
 * How full the context window is, read from the messages on screen (saved or guest),
 * so it updates as soon as a reply's usage arrives.
 */
export const useContextUsage = (
  messages: MessageWithUsage[] = [],
  model?: Pick<ModelSpec, 'context_window'> | null
): ContextUsageSummary | null => {
  return useMemo(() => {
    const latest = [...messages].reverse().find((message) => message?.usage)?.usage;
    if (!latest?.contextTokens || !(latest.contextTokens > 0)) return null;
    const contextWindow = Number(latest.contextWindow || model?.context_window || 0);
    if (contextWindow <= 0) return null;
    const contextTokens = Number(latest.contextTokens);
    return {
      contextTokens,
      contextWindow,
      hasEstimated: Boolean(latest.contextEstimated ?? latest.estimated),
      pct: Math.min(100, (contextTokens / contextWindow) * 100)
    };
  }, [messages, model]);
};
