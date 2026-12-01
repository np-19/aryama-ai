import { create } from 'zustand';
import { getStoredThemeMode, THEME_KEY } from '../lib/theme';
import {
  ACCENT_KEY,
  APP_PALETTE_KEY,
  BLOCK_PALETTE_KEY,
  DEFAULT_ACCENT,
  DEFAULT_TEXT_SIZE,
  TEXT_SIZE_KEY,
  isAccent,
  isPalette,
  isTextSize,
  readPalettePref,
  readPref,
  writePalettePref
} from '../lib/palette';

const SHOW_TURN_TOKENS_KEY = 'bench.showTurnTokens';

const readBoolPref = (key, fallback = false) => {
  if (typeof window === 'undefined') return fallback;
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) return fallback;
    return raw === 'true';
  } catch {
    return fallback;
  }
};

const writeBoolPref = (key, value) => {
  try {
    localStorage.setItem(key, String(Boolean(value)));
  } catch {
    /* ignore */
  }
};

const initialSidebarOpen =
  typeof window !== 'undefined' ? window.matchMedia('(min-width: 768px)').matches : true;

export const useUIStore = create((set, get) => ({
  themeMode: getStoredThemeMode(),
  setThemeMode: (themeMode) => {
    try {
      localStorage.setItem(THEME_KEY, themeMode);
    } catch {
      /* ignore */
    }
    set({ themeMode });
  },
  toggleTheme: () => {
    const resolved = document.documentElement.dataset.theme || 'light';
    get().setThemeMode(resolved === 'dark' ? 'light' : 'dark');
  },

  blockPalette: readPalettePref(BLOCK_PALETTE_KEY),
  setBlockPalette: (value) => {
    if (!isPalette(value)) return;
    writePalettePref(BLOCK_PALETTE_KEY, value);
    set({ blockPalette: value });
  },
  appPalette: readPalettePref(APP_PALETTE_KEY),
  setAppPalette: (value) => {
    if (!isPalette(value)) return;
    writePalettePref(APP_PALETTE_KEY, value);
    set({ appPalette: value });
  },
  accent: readPref(ACCENT_KEY, isAccent, DEFAULT_ACCENT),
  setAccent: (value) => {
    if (!isAccent(value)) return;
    writePalettePref(ACCENT_KEY, value);
    set({ accent: value });
  },
  textSize: readPref(TEXT_SIZE_KEY, isTextSize, DEFAULT_TEXT_SIZE),
  setTextSize: (value) => {
    if (!isTextSize(value)) return;
    writePalettePref(TEXT_SIZE_KEY, value);
    set({ textSize: value });
  },

  sidebarOpen: initialSidebarOpen,
  setSidebarOpen: (sidebarOpen) => set({ sidebarOpen }),
  toggleSidebar: () => set((state) => ({ sidebarOpen: !state.sidebarOpen })),

  inspectorTab: null,
  lastInspectorTab: 'activity',
  setInspectorTab: (inspectorTab) =>
    set({ inspectorTab, ...(inspectorTab ? { lastInspectorTab: inspectorTab } : {}) }),
  openInspector: (inspectorTab = 'activity') =>
    set({ inspectorTab, lastInspectorTab: inspectorTab }),
  toggleInspector: (tab) =>
    set((state) => {
      const targetTab = tab || state.lastInspectorTab || 'activity';
      if (state.inspectorTab === targetTab) {
        return { inspectorTab: null };
      }
      return { inspectorTab: targetTab, lastInspectorTab: targetTab };
    }),
  closeInspector: () => set({ inspectorTab: null }),

  activeTool: null,
  setActiveTool: (activeTool) =>
    set({ activeTool, inspectorTab: 'activity', lastInspectorTab: 'activity' }),
  clearActiveTool: () => set({ activeTool: null }),

  activeSource: null,
  setActiveSource: (activeSource) =>
    set({ activeSource, inspectorTab: 'sources', lastInspectorTab: 'sources' }),
  clearActiveSource: () => set({ activeSource: null }),

  activeArtifact: null,
  setActiveArtifact: (activeArtifact) =>
    set({ activeArtifact, inspectorTab: 'artifacts', lastInspectorTab: 'artifacts' }),
  clearActiveArtifact: () => set({ activeArtifact: null }),

  showTurnTokens: readBoolPref(SHOW_TURN_TOKENS_KEY, false),
  setShowTurnTokens: (value) => {
    const next = Boolean(value);
    writeBoolPref(SHOW_TURN_TOKENS_KEY, next);
    set({ showTurnTokens: next });
  },
  toggleShowTurnTokens: () => {
    const next = !get().showTurnTokens;
    writeBoolPref(SHOW_TURN_TOKENS_KEY, next);
    set({ showTurnTokens: next });
  },

  settingsOpen: false,
  settingsTab: 'general',
  setSettingsTab: (settingsTab) => set({ settingsTab: settingsTab || 'general' }),
  setSettingsOpen: (settingsOpen, settingsTab = 'general') =>
    set((state) => ({ settingsOpen, settingsTab: settingsTab || state.settingsTab })),
  openSettings: (tab = 'general') => set({ settingsOpen: true, settingsTab: tab }),
  closeSettings: () => set({ settingsOpen: false }),

  commandOpen: false,
  setCommandOpen: (commandOpen) => set({ commandOpen }),
  toggleCommand: () => set((state) => ({ commandOpen: !state.commandOpen })),

  shortcutsOpen: false,
  setShortcutsOpen: (shortcutsOpen) => set({ shortcutsOpen }),
  toggleShortcuts: () => set((state) => ({ shortcutsOpen: !state.shortcutsOpen })),
  closeShortcuts: () => set({ shortcutsOpen: false }),

  lightboxUrl: null,
  setLightboxUrl: (lightboxUrl) => set({ lightboxUrl }),

  unsavedChatModalOpen: false,
  unsavedChatModalContext: 'new_chat',
  setUnsavedChatModalOpen: (unsavedChatModalOpen, unsavedChatModalContext = 'new_chat') =>
    set({ unsavedChatModalOpen, unsavedChatModalContext }),

  composerFocusRequested: false,
  requestComposerFocus: () => set({ composerFocusRequested: true }),
  consumeComposerFocus: () => set({ composerFocusRequested: false })
}));
