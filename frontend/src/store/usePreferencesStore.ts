import { create } from 'zustand';
import type { UserPreferences } from '../types/api';
import { apiRequest } from '../lib/api';
import { cacheAccountTheme, getStartupThemeMode, getStoredThemeMode, type ThemeMode } from '../lib/theme';
import {
  TEXT_SIZE_KEY,
  readPref,
  isTextSize,
  type TextSize
} from '../lib/palette';
import { useUIStore } from './useUIStore';
import { useChatStore } from './useChatStore';

export const appearanceFields = {
  themeMode: 'theme_mode',
  textSize: 'text_size'
} as const;

export interface PreferencesData extends Omit<UserPreferences, 'favorites'> {
  [key: string]: unknown;
}

export type PreferencesStatus = 'idle' | 'loading' | 'ready' | 'error';

export interface PreferencesState {
  accountId: string | null;
  status: PreferencesStatus;
  data: PreferencesData;
  load: (accountId: string, signal: AbortSignal) => Promise<void>;
  restoreGuest: () => void;
  save: (changes: Partial<PreferencesData>) => Promise<void>;
  applyChatPreferences: (accountId: string | null | undefined, changes: Partial<PreferencesData>) => void;
}

const appearanceDefaults: {
  themeMode: ThemeMode;
  textSize: TextSize;
} = {
  themeMode: 'system',
  textSize: 'default'
};

const root = '/api/preferences';

export const accountAppearance = (
  data: PreferencesData
): {
  themeMode: ThemeMode;
  textSize: TextSize;
} => ({
  themeMode: (data.theme_mode ?? appearanceDefaults.themeMode) as ThemeMode,
  textSize: (data.text_size ?? appearanceDefaults.textSize) as TextSize
});

export const usePreferencesStore = create<PreferencesState>((set, get) => ({
  accountId: null,
  status: 'idle',
  data: {},

  async load(accountId, signal) {
    set({ accountId, status: 'loading', data: {} });
    useChatStore.setState({ selectedModel: null, selectedModelSpaceId: undefined, thinkingOverride: null });
    useUIStore.setState({ ...appearanceDefaults, themeMode: getStartupThemeMode(), showTurnTokens: false });
    try {
      const data = await apiRequest<PreferencesData>(root, { signal });
      if (signal.aborted || get().accountId !== accountId) return;
      set((state) => ({ status: 'ready', data: { ...data, ...state.data } }));
      const appearance = accountAppearance(data);
      cacheAccountTheme(accountId, appearance.themeMode);
      useUIStore.setState({ ...appearance, showTurnTokens: data.show_turn_tokens ?? false });
    } catch {
      if (!signal.aborted && get().accountId === accountId) set({ status: 'error' });
    }
  },

  restoreGuest() {
    if (get().accountId == null) return;
    set({ accountId: null, status: 'idle', data: {} });
    let showTurnTokens = false;
    try {
      showTurnTokens = localStorage.getItem('bench.showTurnTokens') === 'true';
    } catch {
      // Browser storage can be unavailable.
    }
    useUIStore.setState({
      themeMode: getStoredThemeMode(),
      textSize: readPref(TEXT_SIZE_KEY, isTextSize, appearanceDefaults.textSize),
      showTurnTokens
    });
    useChatStore.getState().restoreGuestChoices();
  },

  async save(changes) {
    const { accountId, status } = get();
    if (!accountId || status !== 'ready') throw new Error('Account preferences are unavailable.');
    await apiRequest(root, { method: 'PATCH', body: changes });
    if (get().accountId !== accountId) return;
    cacheAccountTheme(accountId, changes.theme_mode);
    set((state) => ({ data: { ...state.data, ...changes } }));
    const appearance = Object.fromEntries(
      Object.entries(appearanceFields)
        .filter(([, key]) => key in changes)
        .map(([field, key]) => [field, changes[key]])
    );
    useUIStore.setState({
      ...appearance,
      ...('show_turn_tokens' in changes && { showTurnTokens: Boolean(changes.show_turn_tokens) })
    });
  },

  applyChatPreferences(accountId, changes) {
    if (accountId && get().accountId === accountId) {
      set((state) => ({ data: { ...state.data, ...changes } }));
    }
  }
}));
