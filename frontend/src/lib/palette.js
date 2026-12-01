export const PALETTES = ['mono', 'soft', 'rich'];
export const DEFAULT_PALETTE = 'soft';

export const BLOCK_PALETTE_KEY = 'bench.blockPalette';
export const APP_PALETTE_KEY = 'bench.appPalette';

export const isPalette = (value) => PALETTES.includes(value);

// App accent hue (used by the soft and rich styles; mono ignores it).
export const ACCENTS = ['blue', 'teal', 'green', 'amber', 'orange', 'rose', 'purple'];
export const DEFAULT_ACCENT = 'blue';
export const ACCENT_KEY = 'bench.accent';
export const isAccent = (value) => ACCENTS.includes(value);

// Text size: scales every font size (--fs in index.css). Small is the original scale.
export const TEXT_SIZES = ['small', 'default', 'large'];
export const DEFAULT_TEXT_SIZE = 'default';
export const TEXT_SIZE_KEY = 'bench.textSize';
export const isTextSize = (value) => TEXT_SIZES.includes(value);

/** Stored value if `isValid` accepts it, else `fallback`. */
export const readPref = (key, isValid, fallback) => {
  if (typeof window === 'undefined') return fallback;
  try {
    const stored = localStorage.getItem(key);
    return isValid(stored) ? stored : fallback;
  } catch {
    return fallback;
  }
};

export const readPalettePref = (key) => readPref(key, isPalette, DEFAULT_PALETTE);

export const writePalettePref = (key, value) => {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* ignore */
  }
};

// index.html sets the same attributes before first paint; this keeps them in sync afterwards.
export const applyPalettes = ({ blockPalette, appPalette, accent, textSize }) => {
  const root = document.documentElement;
  root.dataset.blockPalette = isPalette(blockPalette) ? blockPalette : DEFAULT_PALETTE;
  root.dataset.appPalette = isPalette(appPalette) ? appPalette : DEFAULT_PALETTE;
  root.dataset.accent = isAccent(accent) ? accent : DEFAULT_ACCENT;
  root.dataset.textSize = isTextSize(textSize) ? textSize : DEFAULT_TEXT_SIZE;
};
