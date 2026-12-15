export const THEME_KEY = 'bench.theme';

export const THEME_MODES = ['light', 'system', 'dark'];

const THEME_COLORS = { light: '#fcfcfc', dark: '#1a1a1a' };

export const isThemeMode = (value) => THEME_MODES.includes(value);

export const getStoredThemeMode = () => {
  try {
    const stored = localStorage.getItem(THEME_KEY);
    if (stored === 'warm') return 'light';
    return isThemeMode(stored) ? stored : 'system';
  } catch {
    return 'system';
  }
};

export const resolveTheme = (mode) => {
  if (mode === 'light' || mode === 'dark') return mode;
  try {
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  } catch {
    return 'light';
  }
};

export const applyTheme = (mode) => {
  const resolved = resolveTheme(mode);
  document.documentElement.dataset.theme = resolved;
  document.documentElement.style.colorScheme = resolved;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', THEME_COLORS[resolved]);
  return resolved;
};
