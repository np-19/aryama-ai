import { getStoredUser, getToken } from './api';

export const THEME_KEY = 'bench.theme';
const accountThemeKey = (id: string) => `bench.accountTheme.${id}`;

export const THEME_MODES = ['light', 'system', 'dark'] as const;
export type ThemeMode = (typeof THEME_MODES)[number];
export type ResolvedTheme = 'light' | 'dark';

const THEME_COLORS: Record<ResolvedTheme, string> = { light: '#f8f7f3', dark: '#171512' };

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

export const getStartupThemeMode = (): ThemeMode => {
  try {
    const accountId = getToken() ? getStoredUser()?.id : null;
    const cached = accountId ? localStorage.getItem(accountThemeKey(accountId)) : null;
    if (isThemeMode(cached)) return cached;
  } catch {
    // The device preference is still available when storage fails.
  }
  return getStoredThemeMode();
};

export const cacheAccountTheme = (accountId: string, mode: unknown): void => {
  if (!isThemeMode(mode)) return;
  try {
    localStorage.setItem(accountThemeKey(accountId), mode);
  } catch {
    // Preferences are already saved on the server.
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
