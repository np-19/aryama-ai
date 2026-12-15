import { useMemo } from 'react';

/**
 * How full the context window is, read from the messages on screen (saved or guest),
 * so it updates as soon as a reply's usage arrives.
 */
export const useContextUsage = (messages = [], model) => {
  return useMemo(() => {
    const latest = [...messages].reverse().find((message) => message?.usage)?.usage;
    if (!(latest?.contextTokens > 0)) return null;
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
