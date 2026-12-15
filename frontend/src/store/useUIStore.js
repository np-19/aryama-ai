import { create } from 'zustand';
import { INSPECTOR_OVERLAY_QUERY, MOBILE_QUERY } from '../lib/constants';
import { getStoredThemeMode, THEME_KEY } from '../lib/theme';
import {
  ACCENT_KEY,
  APP_PALETTE_KEY,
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

// Desktop panels can stay open behind a dialog. Overlay panels share the modal surface.
const closeWorkspaceOverlays = (except) => ({
  ...(except !== 'sidebar' && typeof window !== 'undefined' && window.matchMedia(MOBILE_QUERY).matches ? { sidebarOpen: false } : {}),
  ...(except !== 'inspector' && typeof window !== 'undefined' && window.matchMedia(INSPECTOR_OVERLAY_QUERY).matches ? { inspectorTab: null } : {}),
  commandOpen: false,
  shortcutsOpen: false,
  settingsOpen: false,
});

const panelOpening = (panel, query) =>
  typeof window !== 'undefined' && window.matchMedia(query).matches
    ? closeWorkspaceOverlays(panel)
    : {};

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
  closeWorkspaceOverlays: () => set(closeWorkspaceOverlays()),
  setSidebarOpen: (sidebarOpen) => set({
    ...(sidebarOpen ? panelOpening('sidebar', MOBILE_QUERY) : {}),
    sidebarOpen,
  }),
  toggleSidebar: () => get().setSidebarOpen(!get().sidebarOpen),

  inspectorTab: null,
  lastInspectorTab: 'activity',
  setInspectorTab: (inspectorTab) =>
    set(inspectorTab ? {
      ...panelOpening('inspector', INSPECTOR_OVERLAY_QUERY),
      inspectorTab,
      lastInspectorTab: inspectorTab,
    } : { inspectorTab: null }),
  openInspector: (tab = 'activity') => get().setInspectorTab(tab),
  toggleInspector: (tab) => {
    const { inspectorTab, lastInspectorTab } = get();
    const target = tab || lastInspectorTab;
    get().setInspectorTab(inspectorTab === target ? null : target);
  },
  closeInspector: () => get().setInspectorTab(null),

  activeTool: null,
  setActiveTool: (activeTool) => set({
    ...panelOpening('inspector', INSPECTOR_OVERLAY_QUERY),
    activeTool, inspectorTab: 'activity', lastInspectorTab: 'activity',
  }),
  clearActiveTool: () => set({ activeTool: null }),

  activeSource: null,
  setActiveSource: (activeSource) => set({
    ...panelOpening('inspector', INSPECTOR_OVERLAY_QUERY),
    activeSource, inspectorTab: 'sources', lastInspectorTab: 'sources',
  }),
  clearActiveSource: () => set({ activeSource: null }),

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
    set((state) => ({
      ...(settingsOpen ? closeWorkspaceOverlays() : {}),
      settingsOpen, settingsTab: settingsTab || state.settingsTab,
    })),
  openSettings: (tab = 'general') => get().setSettingsOpen(true, tab),
  closeSettings: () => set({ settingsOpen: false }),

  commandOpen: false,
  setCommandOpen: (commandOpen) => set(commandOpen ? { ...closeWorkspaceOverlays(), commandOpen } : { commandOpen }),
  toggleCommand: () => get().setCommandOpen(!get().commandOpen),

  shortcutsOpen: false,
  setShortcutsOpen: (shortcutsOpen) => set(shortcutsOpen ? { ...closeWorkspaceOverlays(), shortcutsOpen } : { shortcutsOpen }),
  toggleShortcuts: () => get().setShortcutsOpen(!get().shortcutsOpen),
  closeShortcuts: () => set({ shortcutsOpen: false }),

  lightboxUrl: null,
  setLightboxUrl: (lightboxUrl) => set({ lightboxUrl }),

  unsavedChatModalOpen: false,
  setUnsavedChatModalOpen: (unsavedChatModalOpen) => set({ unsavedChatModalOpen }),

  composerFocusRequested: false,
  requestComposerFocus: () => set({ composerFocusRequested: true }),
  consumeComposerFocus: () => set({ composerFocusRequested: false })
}));
