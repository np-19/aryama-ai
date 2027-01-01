import { create } from 'zustand';
import { INSPECTOR_OVERLAY_QUERY, MOBILE_QUERY } from '../lib/constants';
import { getStartupThemeMode, THEME_KEY, type ThemeMode } from '../lib/theme';
import {
  DEFAULT_TEXT_SIZE,
  TEXT_SIZE_KEY,
  isTextSize,
  readPref,
  writePalettePref,
  type TextSize
} from '../lib/palette';

const SHOW_TURN_TOKENS_KEY = 'bench.showTurnTokens';

const readBoolPref = (key: string, fallback = false): boolean => {
  if (typeof window === 'undefined') return fallback;
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) return fallback;
    return raw === 'true';
  } catch {
    return fallback;
  }
};

const writeBoolPref = (key: string, value: boolean): void => {
  try {
    localStorage.setItem(key, String(Boolean(value)));
  } catch {
    /* ignore */
  }
};

export type InspectorTab = 'activity' | 'sources' | 'usage';

export interface UIState {
  themeMode: ThemeMode;
  setThemeMode: (themeMode: ThemeMode) => void;

  textSize: TextSize;
  setTextSize: (value: string) => void;

  sidebarOpen: boolean;
  sidebarCollapsed: boolean;
  closeWorkspaceOverlays: () => void;
  setSidebarOpen: (sidebarOpen: boolean) => void;
  toggleSidebar: () => void;
  toggleSidebarCollapsed: () => void;

  inspectorTab: InspectorTab | null;
  lastInspectorTab: InspectorTab;
  setInspectorTab: (inspectorTab: InspectorTab | null) => void;
  toggleInspector: (tab?: InspectorTab) => void;
  closeInspector: () => void;

  activeArtifact: Record<string, unknown> | null;
  openArtifact: (activeArtifact: Record<string, unknown> | null) => void;
  closeArtifact: () => void;

  activeTool: Record<string, unknown> | null;
  setActiveTool: (activeTool: Record<string, unknown> | null) => void;
  clearActiveTool: () => void;

  activeSource: Record<string, unknown> | null;
  setActiveSource: (activeSource: Record<string, unknown> | null) => void;
  clearActiveSource: () => void;

  showTurnTokens: boolean;
  setShowTurnTokens: (value: boolean) => void;

  settingsOpen: boolean;
  settingsTab: string;
  setSettingsTab: (settingsTab?: string) => void;
  setSettingsOpen: (settingsOpen: boolean, settingsTab?: string) => void;
  openSettings: (tab?: string) => void;
  closeSettings: () => void;

  commandOpen: boolean;
  setCommandOpen: (commandOpen: boolean) => void;
  toggleCommand: () => void;

  shortcutsOpen: boolean;
  setShortcutsOpen: (shortcutsOpen: boolean) => void;
  toggleShortcuts: () => void;
  closeShortcuts: () => void;

  lightboxUrl: string | null;
  setLightboxUrl: (lightboxUrl: string | null) => void;

  unsavedChatModalOpen: boolean;
  setUnsavedChatModalOpen: (unsavedChatModalOpen: boolean) => void;

  composerFocusRequested: boolean;
  requestComposerFocus: () => void;
  consumeComposerFocus: () => void;
}

// Desktop panels can stay open behind a dialog. Overlay panels share the modal surface.
const closeWorkspaceOverlays = (except?: 'sidebar' | 'inspector'): Partial<UIState> => ({
  ...(except !== 'sidebar' && typeof window !== 'undefined' && window.matchMedia(MOBILE_QUERY).matches
    ? { sidebarOpen: false }
    : {}),
  ...(except !== 'inspector' &&
  typeof window !== 'undefined' &&
  window.matchMedia(INSPECTOR_OVERLAY_QUERY).matches
    ? { inspectorTab: null }
    : {}),
  commandOpen: false,
  shortcutsOpen: false,
  settingsOpen: false
});

const panelOpening = (panel: 'sidebar' | 'inspector', query: string): Partial<UIState> =>
  typeof window !== 'undefined' && window.matchMedia(query).matches
    ? closeWorkspaceOverlays(panel)
    : {};

export const useUIStore = create<UIState>((set, get) => ({
  themeMode: getStartupThemeMode(),
  setThemeMode: (themeMode) => {
    try {
      localStorage.setItem(THEME_KEY, themeMode);
    } catch {
      /* ignore */
    }
    set({ themeMode });
  },

  textSize: readPref(TEXT_SIZE_KEY, isTextSize, DEFAULT_TEXT_SIZE),
  setTextSize: (value) => {
    if (!isTextSize(value)) return;
    writePalettePref(TEXT_SIZE_KEY, value);
    set({ textSize: value });
  },

  sidebarOpen: false,
  sidebarCollapsed: false,
  closeWorkspaceOverlays: () => set(closeWorkspaceOverlays()),
  setSidebarOpen: (sidebarOpen) =>
    set({
      ...(sidebarOpen ? panelOpening('sidebar', MOBILE_QUERY) : {}),
      sidebarOpen
    }),
  toggleSidebar: () => get().setSidebarOpen(!get().sidebarOpen),
  toggleSidebarCollapsed: () => set((state) => ({ sidebarCollapsed: !state.sidebarCollapsed })),

  inspectorTab: null,
  lastInspectorTab: 'usage',
  setInspectorTab: (inspectorTab) =>
    set(
      inspectorTab
        ? {
            ...panelOpening('inspector', INSPECTOR_OVERLAY_QUERY),
            inspectorTab,
            lastInspectorTab: inspectorTab,
            activeArtifact: null
          }
        : { inspectorTab: null }
    ),
  toggleInspector: (tab) => {
    const { inspectorTab, lastInspectorTab } = get();
    const target = tab || lastInspectorTab;
    get().setInspectorTab(inspectorTab && (!tab || inspectorTab === target) ? null : target);
  },
  closeInspector: () => get().setInspectorTab(null),

  activeArtifact: null,
  openArtifact: (activeArtifact) =>
    set({
      ...panelOpening('inspector', INSPECTOR_OVERLAY_QUERY),
      inspectorTab: null,
      activeArtifact
    }),
  closeArtifact: () => set({ activeArtifact: null }),

  activeTool: null,
  setActiveTool: (activeTool) =>
    set({
      ...panelOpening('inspector', INSPECTOR_OVERLAY_QUERY),
      activeTool,
      inspectorTab: 'activity',
      lastInspectorTab: 'activity',
      activeArtifact: null
    }),
  clearActiveTool: () => set({ activeTool: null }),

  activeSource: null,
  setActiveSource: (activeSource) =>
    set({
      ...panelOpening('inspector', INSPECTOR_OVERLAY_QUERY),
      activeSource,
      inspectorTab: 'sources',
      lastInspectorTab: 'sources',
      activeArtifact: null
    }),
  clearActiveSource: () => set({ activeSource: null }),

  showTurnTokens: readBoolPref(SHOW_TURN_TOKENS_KEY, false),
  setShowTurnTokens: (value) => {
    const next = Boolean(value);
    writeBoolPref(SHOW_TURN_TOKENS_KEY, next);
    set({ showTurnTokens: next });
  },

  settingsOpen: false,
  settingsTab: 'general',
  setSettingsTab: (settingsTab) => set({ settingsTab: settingsTab || 'general' }),
  setSettingsOpen: (settingsOpen, settingsTab = 'general') =>
    set((state) => ({
      ...(settingsOpen ? closeWorkspaceOverlays() : {}),
      settingsOpen,
      settingsTab: settingsTab || state.settingsTab
    })),
  openSettings: (tab = 'general') => get().setSettingsOpen(true, tab),
  closeSettings: () => set({ settingsOpen: false }),

  commandOpen: false,
  setCommandOpen: (commandOpen) =>
    set(commandOpen ? { ...closeWorkspaceOverlays(), commandOpen } : { commandOpen }),
  toggleCommand: () => get().setCommandOpen(!get().commandOpen),

  shortcutsOpen: false,
  setShortcutsOpen: (shortcutsOpen) =>
    set(shortcutsOpen ? { ...closeWorkspaceOverlays(), shortcutsOpen } : { shortcutsOpen }),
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
