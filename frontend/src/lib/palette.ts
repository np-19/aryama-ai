export const PALETTES = ['bw', 'mono', 'soft', 'rich'] as const;
export type AppPalette = (typeof PALETTES)[number];
export const DEFAULT_PALETTE: AppPalette = 'bw';

export const PALETTE_LABELS: Record<AppPalette, string> = {
  bw: 'B&W',
  mono: 'Mono',
  soft: 'Soft',
  rich: 'Rich'
};

export const APP_PALETTE_KEY = 'bench.appPalette';

export const isPalette = (value: unknown): value is AppPalette =>
  typeof value === 'string' && (PALETTES as readonly string[]).includes(value);

// App accent hue (used by soft and rich styles; B&W and Mono ignore it).
export const ACCENTS = ['blue', 'teal', 'green', 'amber', 'orange', 'rose', 'purple'] as const;
export type Accent = (typeof ACCENTS)[number];
export const DEFAULT_ACCENT: Accent = 'blue';
export const ACCENT_KEY = 'bench.accent';
export const isAccent = (value: unknown): value is Accent =>
  typeof value === 'string' && (ACCENTS as readonly string[]).includes(value);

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

export const readPalettePref = (key: string): AppPalette => readPref(key, isPalette, DEFAULT_PALETTE);

export const writePalettePref = (key: string, value: string): void => {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* ignore */
  }
};

export interface PaletteOptions {
  appPalette?: AppPalette | string | null;
  accent?: Accent | string | null;
  textSize?: TextSize | string | null;
}

// index.html sets the same attributes before first paint; this keeps them in sync afterwards.
export const applyPalettes = ({ appPalette, accent, textSize }: PaletteOptions): void => {
  const root = document.documentElement;
  root.dataset.appPalette = isPalette(appPalette) ? appPalette : DEFAULT_PALETTE;
  root.dataset.accent = isAccent(accent) ? accent : DEFAULT_ACCENT;
  root.dataset.textSize = isTextSize(textSize) ? textSize : DEFAULT_TEXT_SIZE;
};
