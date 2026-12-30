import { create } from 'zustand';
import type { UserPreferences } from '../types/api';
import { apiRequest } from '../lib/api';
import { getStoredThemeMode, type ThemeMode } from '../lib/theme';
import {
  APP_PALETTE_KEY,
  ACCENT_KEY,
  TEXT_SIZE_KEY,
  readPalettePref,
  readPref,
  isAccent,
  isTextSize,
  type AppPalette,
  type Accent,
  type TextSize
} from '../lib/palette';
import { useUIStore } from './useUIStore';
import { useChatStore } from './useChatStore';

export const appearanceFields = {
  themeMode: 'theme_mode',
  appPalette: 'app_palette',
  accent: 'accent',
  textSize: 'text_size'
} as const;

export interface FavoriteEntry {
  kind: 'chat' | 'space';
  id: string;
}

export interface PreferencesData extends Omit<UserPreferences, 'favorites'> {
  favorites?: FavoriteEntry[] | null;
  [key: string]: unknown;
}

export type PreferencesStatus = 'idle' | 'loading' | 'ready' | 'error';

export interface PreferencesState {
  accountId: string | null;
  status: PreferencesStatus;
  data: PreferencesData;
  pendingFavorite: boolean;
  load: (accountId: string, signal: AbortSignal) => Promise<void>;
  restoreGuest: () => void;
  save: (changes: Partial<PreferencesData>) => Promise<void>;
  setFavorite: (entry: string, pinned: boolean) => Promise<void>;
  applyChatPreferences: (accountId: string | null | undefined, changes: Partial<PreferencesData>) => void;
}

const appearanceDefaults: {
  themeMode: ThemeMode;
  appPalette: AppPalette;
  accent: Accent;
  textSize: TextSize;
} = {
  themeMode: 'system',
  appPalette: 'bw',
  accent: 'blue',
  textSize: 'default'
};

const emptyFavorites: FavoriteEntry[] = [];
const root = '/api/preferences';

export const accountAppearance = (
  data: PreferencesData
): {
  themeMode: ThemeMode;
  appPalette: AppPalette;
  accent: Accent;
  textSize: TextSize;
} => ({
  themeMode: (data.theme_mode ?? appearanceDefaults.themeMode) as ThemeMode,
  appPalette: (data.app_palette ?? appearanceDefaults.appPalette) as AppPalette,
  accent: (data.accent ?? appearanceDefaults.accent) as Accent,
  textSize: (data.text_size ?? appearanceDefaults.textSize) as TextSize
});

function readLegacyFavorites(accountId: string): FavoriteEntry[] {
  try {
    const entries: unknown = JSON.parse(
      localStorage.getItem(`aryama.sidebar.favorites.${accountId}`) || '[]'
    );
    if (!Array.isArray(entries)) return [];
    return entries.slice(0, 500).flatMap((entry): FavoriteEntry[] => {
      if (typeof entry !== 'string') return [];
      const [kind, id, extra] = entry.split(':');
      return !extra &&
        (kind === 'chat' || kind === 'space') &&
        /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(id)
        ? [{ kind, id }]
        : [];
    });
  } catch {
    return [];
  }
}

export const usePreferencesStore = create<PreferencesState>((set, get) => ({
  accountId: null,
  status: 'idle',
  data: {},
  pendingFavorite: false,

  async load(accountId, signal) {
    set({ accountId, status: 'loading', data: {}, pendingFavorite: false });
    useChatStore.setState({ selectedModel: null, selectedModelSpaceId: undefined, thinkingOverride: null });
    useUIStore.setState({ ...appearanceDefaults, showTurnTokens: false });
    try {
      const data = await apiRequest<PreferencesData>(root, { signal });
      if (data.favorites == null) {
        const items = readLegacyFavorites(accountId);
        if (items.length) {
          data.favorites = await apiRequest<FavoriteEntry[]>(`${root}/favorites/import`, {
            method: 'PUT',
            body: { items },
            signal
          });
        }
      }
      if (signal.aborted || get().accountId !== accountId) return;
      set((state) => ({ status: 'ready', data: { ...data, ...state.data } }));
      useUIStore.setState({ ...accountAppearance(data), showTurnTokens: data.show_turn_tokens ?? false });
    } catch {
      if (!signal.aborted && get().accountId === accountId) set({ status: 'error' });
    }
  },

  restoreGuest() {
    if (get().accountId == null) return;
    set({ accountId: null, status: 'idle', data: {}, pendingFavorite: false });
    let showTurnTokens = false;
    try {
      showTurnTokens = localStorage.getItem('bench.showTurnTokens') === 'true';
    } catch {
      // Browser storage can be unavailable.
    }
    useUIStore.setState({
      themeMode: getStoredThemeMode(),
      appPalette: readPalettePref(APP_PALETTE_KEY),
      accent: readPref(ACCENT_KEY, isAccent, appearanceDefaults.accent),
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

  async setFavorite(entry, pinned) {
    const { status, accountId, pendingFavorite } = get();
    if (status !== 'ready' || pendingFavorite) return;
    const [kind, id] = entry.split(':');
    set({ pendingFavorite: true });
    try {
      const favorites = await apiRequest<FavoriteEntry[]>(`${root}/favorites/${kind}/${id}`, {
        method: 'PUT',
        body: { pinned }
      });
      if (get().accountId === accountId) set((state) => ({ data: { ...state.data, favorites } }));
    } finally {
      if (get().accountId === accountId) set({ pendingFavorite: false });
    }
  },

  applyChatPreferences(accountId, changes) {
    if (accountId && get().accountId === accountId) {
      set((state) => ({ data: { ...state.data, ...changes } }));
    }
  }
}));

export const selectFavorites = (state: PreferencesState): FavoriteEntry[] =>
  state.data.favorites ?? emptyFavorites;
