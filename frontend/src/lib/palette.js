export const PALETTES = ['mono', 'soft', 'rich'];
export const DEFAULT_PALETTE = 'soft';

export const BLOCK_PALETTE_KEY = 'bench.blockPalette';
export const APP_PALETTE_KEY = 'bench.appPalette';

export const isPalette = (value) => PALETTES.includes(value);

export const readPalettePref = (key) => {
  if (typeof window === 'undefined') return DEFAULT_PALETTE;
  try {
    const stored = localStorage.getItem(key);
    return isPalette(stored) ? stored : DEFAULT_PALETTE;
  } catch {
    return DEFAULT_PALETTE;
  }
};

export const writePalettePref = (key, value) => {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* ignore */
  }
};

// index.html sets the same attributes before first paint; this keeps them in sync afterwards.
export const applyPalettes = ({ blockPalette, appPalette }) => {
  const root = document.documentElement;
  root.dataset.blockPalette = isPalette(blockPalette) ? blockPalette : DEFAULT_PALETTE;
  root.dataset.appPalette = isPalette(appPalette) ? appPalette : DEFAULT_PALETTE;
};
