// Text size: scales every font size (--fs in index.css). Small is the original scale.
export const TEXT_SIZES = ['small', 'default', 'large'] as const;
export type TextSize = (typeof TEXT_SIZES)[number];
export const DEFAULT_TEXT_SIZE: TextSize = 'default';
export const TEXT_SIZE_KEY = 'bench.textSize';
export const isTextSize = (value: unknown): value is TextSize =>
  typeof value === 'string' && (TEXT_SIZES as readonly string[]).includes(value);

/** Stored value if `isValid` accepts it, else `fallback`. */
export const readPref = <T extends string>(
  key: string,
  isValid: (value: unknown) => value is T,
  fallback: T
): T => {
  if (typeof window === 'undefined') return fallback;
  try {
    const stored = localStorage.getItem(key);
    return isValid(stored) ? stored : fallback;
  } catch {
    return fallback;
  }
};

export const writePalettePref = (key: string, value: string): void => {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* ignore */
  }
};

export interface PaletteOptions {
  textSize?: TextSize | string | null;
}

// index.html sets the same attribute before first paint; this keeps it in sync afterwards.
export const applyPalettes = ({ textSize }: PaletteOptions): void => {
  document.documentElement.dataset.textSize = isTextSize(textSize) ? textSize : DEFAULT_TEXT_SIZE;
};
