import { create } from 'zustand';
import { apiRequest } from '../lib/api';
import { getStoredThemeMode } from '../lib/theme';
import { APP_PALETTE_KEY, ACCENT_KEY, TEXT_SIZE_KEY, readPalettePref, readPref, isAccent, isTextSize } from '../lib/palette';
import { useUIStore } from './useUIStore';
import { useChatStore } from './useChatStore';

export const appearanceFields = {
  themeMode: 'theme_mode',
  appPalette: 'app_palette',
  accent: 'accent',
  textSize: 'text_size',
};

const appearanceDefaults = { themeMode: 'system', appPalette: 'bw', accent: 'blue', textSize: 'default' };
const emptyFavorites = [];
const root = '/api/preferences';

export const accountAppearance = (data) => Object.fromEntries(Object.entries(appearanceFields).map(
  ([field, key]) => [field, data[key] ?? appearanceDefaults[field]]
));

function readLegacyFavorites(accountId) {
  try {
    const entries = JSON.parse(localStorage.getItem(`aryama.sidebar.favorites.${accountId}`) || '[]');
    if (!Array.isArray(entries)) return [];
    return entries.slice(0, 500).flatMap((entry) => {
      if (typeof entry !== 'string') return [];
      const [kind, id, extra] = entry.split(':');
      return !extra && ['chat', 'space'].includes(kind) &&
        /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(id) ? [{ kind, id }] : [];
    });
  } catch {
    return [];
  }
}

export const usePreferencesStore = create((set, get) => ({
  accountId: null,
  status: 'idle',
  data: {},
  pendingFavorite: false,

  async load(accountId, signal) {
    set({ accountId, status: 'loading', data: {}, pendingFavorite: false });
    useChatStore.setState({ selectedModel: null, selectedModelSpaceId: undefined, thinkingOverride: null });
    useUIStore.setState({ ...appearanceDefaults, showTurnTokens: false });
    try {
      const data = await apiRequest(root, { signal });
      if (data.favorites == null) {
        const items = readLegacyFavorites(accountId);
        if (items.length) {
          data.favorites = await apiRequest(`${root}/favorites/import`, { method: 'PUT', body: { items }, signal });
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
      showTurnTokens,
    });
    useChatStore.getState().restoreGuestChoices();
  },

  async save(changes) {
    const { accountId, status } = get();
    if (!accountId || status !== 'ready') throw new Error('Account preferences are unavailable.');
    await apiRequest(root, { method: 'PATCH', body: changes });
    if (get().accountId !== accountId) return;
    set((state) => ({ data: { ...state.data, ...changes } }));
    const appearance = Object.fromEntries(Object.entries(appearanceFields).filter(([, key]) => key in changes)
      .map(([field, key]) => [field, changes[key]]));
    useUIStore.setState({ ...appearance, ...('show_turn_tokens' in changes && { showTurnTokens: changes.show_turn_tokens }) });
  },

  async setFavorite(entry, pinned) {
    const { status, accountId, pendingFavorite } = get();
    if (status !== 'ready' || pendingFavorite) return;
    const [kind, id] = entry.split(':');
    set({ pendingFavorite: true });
    try {
      const favorites = await apiRequest(`${root}/favorites/${kind}/${id}`, {
        method: 'PUT', body: { pinned },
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
  },
}));

export const selectFavorites = (state) => state.data.favorites ?? emptyFavorites;
