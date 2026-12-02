import { useEffect, useState } from 'react';

// Theme and palette live as data attributes on <html>. Blocks that bake colours into
// their output (mermaid, exported images) re-render when this key changes.
const ATTRS = ['data-theme', 'data-block-palette', 'data-app-palette', 'data-accent', 'data-text-size'];

const readKey = () =>
  typeof document === 'undefined'
    ? ''
    : ATTRS.map((a) => document.documentElement.getAttribute(a) || '').join('|');

export function useThemeKey() {
  const [key, setKey] = useState(readKey);
  useEffect(() => {
    if (typeof MutationObserver === 'undefined') return undefined;
    const obs = new MutationObserver(() => setKey(readKey()));
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ATTRS });
    return () => obs.disconnect();
  }, []);
  return key;
}

// A CSS colour expression such as `var(--c1)` resolved to an rgb() string.
export function resolveColor(expr, fallback = '#000000') {
  if (typeof document === 'undefined' || !document.body) return fallback;
  const el = document.createElement('span');
  el.style.display = 'none';
  el.style.color = expr;
  document.body.appendChild(el);
  const value = getComputedStyle(el).color;
  el.remove();
  return value || fallback;
}

export const isDarkTheme = () =>
  typeof document !== 'undefined' && document.documentElement.dataset.theme === 'dark';

export function readFontScale() {
  if (typeof window === 'undefined' || typeof getComputedStyle === 'undefined') return 1;
  const raw = getComputedStyle(document.documentElement).getPropertyValue('--fs');
  const parsed = parseFloat(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 1;
}

export const readBlockPalette = () =>
  (typeof document !== 'undefined' && document.documentElement.dataset.blockPalette) || 'mono';
