import type { ModelSpec } from '../types/api';
import { useAuthStore } from '../store/useAuthStore';
import { useChatStore, type ChatState } from '../store/useChatStore';
import { usePreferencesStore } from '../store/usePreferencesStore';
import { useModels } from './useModels';

export const selectedModelForSpace = (
  chat: Pick<ChatState, 'selectedModel' | 'selectedModelSpaceId'>,
  spaceId: string | null | undefined
): string | null =>
  chat.selectedModelSpaceId === undefined || chat.selectedModelSpaceId === (spaceId ?? null)
    ? chat.selectedModel
    : null;

export interface ComposerModelResult {
  query: ReturnType<typeof useModels>;
  activeModel: ModelSpec | undefined;
  unavailable: boolean;
  selectedModelId: string | null;
  thinkingMode: string;
}

export const useComposerModel = (
  spaceId?: string | null,
  spaceModelId?: string | null
): ComposerModelResult => {
  const query = useModels();
  const { data: models } = query;
  const accountId = useAuthStore((state) => state.user?.id);
  const explicit = useChatStore((chat) => selectedModelForSpace(chat, spaceId));
  const thinkingOverride = useChatStore((chat) => chat.thinkingOverride);
  const guestThinking = useChatStore((chat) => chat.thinkingMode);
  const lastModelId = usePreferencesStore((state) =>
    state.accountId === accountId ? state.data.last_model_id : null
  );
  const lastThinking = usePreferencesStore((state) =>
    state.accountId === accountId ? state.data.thinking_mode : null
  );
  const choices = [explicit, spaceModelId, lastModelId].filter(
    (id): id is string => Boolean(id)
  );
  const activeModel =
    choices.map((id) => models?.find((model) => model.id === id)).find(Boolean) ??
    models?.find((model) => model.is_default) ??
    models?.[0];
  const unavailable = Boolean(choices[0] && models && choices[0] !== activeModel?.id);
  return {
    query,
    activeModel,
    unavailable,
    selectedModelId: explicit,
    thinkingMode: thinkingOverride ?? (accountId ? lastThinking : guestThinking) ?? 'balanced'
  };
};
