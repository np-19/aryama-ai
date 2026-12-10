import { useMemo } from 'react';
import { useChatStore } from '../store/useChatStore';
import { useModels } from './useModels';

/**
 * How full the context window is, read from the messages on screen (saved or guest),
 * so it updates as soon as a reply's usage arrives.
 */
export const useContextUsage = (messages = []) => {
  const { data: models = [] } = useModels();
  const selectedModel = useChatStore((state) => state.selectedModel);

  return useMemo(() => {
    const latest = [...messages].reverse().find((message) => message?.usage)?.usage;
    if (!(latest?.contextTokens > 0)) return null;
    const model =
      models.find((m) => m.id === selectedModel) || models.find((m) => m.is_default);
    const contextWindow = Number(latest.contextWindow || model?.context_window || 0);
    if (contextWindow <= 0) return null;
    const contextTokens = Number(latest.contextTokens);
    return {
      contextTokens,
      contextWindow,
      hasEstimated: Boolean(latest.contextEstimated ?? latest.estimated),
      pct: Math.min(100, (contextTokens / contextWindow) * 100)
    };
  }, [messages, models, selectedModel]);
};
