import { afterEach, describe, expect, it, vi } from 'vitest';
import { applyTheme, cacheAccountTheme, getStartupThemeMode, getStoredThemeMode, resolveTheme, THEME_KEY } from './theme';

describe('theme appearance', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
    delete document.documentElement.dataset.theme;
    document.documentElement.style.colorScheme = '';
  });

  it('loads a saved Warm appearance as Light even when the device prefers dark', () => {
    localStorage.setItem(THEME_KEY, 'warm');
    vi.spyOn(window, 'matchMedia').mockReturnValue({ matches: true } as MediaQueryList);

    expect(getStoredThemeMode()).toBe('light');
    expect(applyTheme(getStoredThemeMode())).toBe('light');
    expect(document.documentElement.dataset.theme).toBe('light');
    expect(document.documentElement.style.colorScheme).toBe('light');
  });

  it('uses the cached account appearance before preferences load', () => {
    localStorage.setItem(THEME_KEY, 'dark');
    localStorage.setItem('bench.accessToken', 'tok');
    localStorage.setItem('bench.user', JSON.stringify({ id: 'u1', email: 'a@b.c' }));
    vi.spyOn(window, 'matchMedia').mockReturnValue({ matches: true } as MediaQueryList);

    cacheAccountTheme('u1', 'light');
    expect(getStartupThemeMode()).toBe('light');

    localStorage.removeItem('bench.accessToken');
    expect(getStartupThemeMode()).toBe('dark');
  });

  it.each(['light', 'dark'] as const)('keeps %s distinct and follows the system when selected', (mode) => {
    vi.spyOn(window, 'matchMedia').mockReturnValue({ matches: mode === 'dark' } as MediaQueryList);
    localStorage.setItem(THEME_KEY, 'unknown');

    expect(resolveTheme(getStoredThemeMode())).toBe(mode);
    expect(applyTheme(mode)).toBe(mode);
    expect(document.documentElement.dataset.theme).toBe(mode);
    expect(document.documentElement.style.colorScheme).toBe(mode);
  });
});
