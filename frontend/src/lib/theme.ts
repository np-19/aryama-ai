export const THEME_KEY = 'bench.theme';

export const THEME_MODES = ['light', 'system', 'dark'] as const;
export type ThemeMode = (typeof THEME_MODES)[number];
export type ResolvedTheme = 'light' | 'dark';

const THEME_COLORS: Record<ResolvedTheme, string> = { light: '#fcfcfc', dark: '#1a1a1a' };

export const isThemeMode = (value: unknown): value is ThemeMode =>
  typeof value === 'string' && (THEME_MODES as readonly string[]).includes(value);

export const getStoredThemeMode = (): ThemeMode => {
  try {
    const stored = localStorage.getItem(THEME_KEY);
    if (stored === 'warm') return 'light';
    return isThemeMode(stored) ? stored : 'system';
  } catch {
    return 'system';
  }
};

export const resolveTheme = (mode: ThemeMode | string | null | undefined): ResolvedTheme => {
  if (mode === 'light' || mode === 'dark') return mode;
  try {
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  } catch {
    return 'light';
  }
};

export const applyTheme = (mode: ThemeMode | string | null | undefined): ResolvedTheme => {
  const resolved = resolveTheme(mode);
  document.documentElement.dataset.theme = resolved;
  document.documentElement.style.colorScheme = resolved;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', THEME_COLORS[resolved]);
  return resolved;
};
