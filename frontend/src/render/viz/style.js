// Colours, text and number helpers shared by the viz charts.
import { fmt } from '../blocks/format';

export const colour = (index) => `var(--c${(index % 5) + 1})`;
export const DASHES = ['none', '6 4', '1.5 3', '9 3 2 3', '2 2 6 2'];
// Same rule as ChartView's bars: the first series is solid, later ones are hatched
// in the mono palette and from the third series on.
export const isHatched = (index, mono) => index > 0 && (mono || index >= 2);
export const seriesFill = (id, index, mono) => (isHatched(index, mono) ? `url(#${id}-${index})` : colour(index));
export const tickStyle = (scale = 1) => ({ fill: 'var(--muted)', fontFamily: 'monospace', fontSize: 11 * scale });
export const valueText = (value, unit) => (typeof value === 'number' ? `${fmt(value)}${unit ? ` ${unit}` : ''}` : 'Missing');
export const signed = (value) => (typeof value === 'number' ? `${value > 0 ? '+' : value < 0 ? '−' : ''}${fmt(Math.abs(value))}` : 'Missing');

export function shortLabel(value, max = 24) {
  const characters = Array.from(String(value ?? ''));
  return characters.length > max ? `${characters.slice(0, max - 1).join('')}…` : characters.join('');
}

// Rough pixel width of mono text at the tick size.
export const monoWidth = (text, scale = 1) => String(text ?? '').length * 6.7 * scale;

// Point shapes tell groups apart without relying on colour.
export const SHAPES = ['circle', 'square', 'triangle', 'diamond', 'cross'];

// Chart types drawn by this toolkit instead of Recharts.
export const VIZ_TYPES = ['scatter', 'bubble', 'combo', 'waterfall', 'funnel'];

// Category labels as 1–2 lines that fit a slot of `slotPx`; null when even short
// labels don't fit (the axis then thins them out instead).
export function wrapLabels(labels, slotPx, scale = 1) {
  const max = Math.floor((slotPx - 4) / (6.7 * scale));
  if (max < 5) return null;
  return labels.map((label) => {
    const words = String(label ?? '').split(/\s+/).filter(Boolean);
    const lines = [''];
    for (const w of words) {
      const cur = lines[lines.length - 1];
      if (!cur) lines[lines.length - 1] = w;
      else if (`${cur} ${w}`.length <= max) lines[lines.length - 1] = `${cur} ${w}`;
      else lines.push(w);
    }
    const out = lines.slice(0, 2).map((l) => shortLabel(l, max));
    if (lines.length > 2) out[1] = shortLabel(`${out[1]} ${lines.slice(2).join(' ')}`, max);
    return out;
  });
}

// Axis title for a value column with an optional unit, without saying it twice.
export const axisTitle = (column, unit) => {
  const c = String(column ?? '');
  if (!unit) return c;
  return String(unit).toLowerCase().includes(c.toLowerCase()) ? String(unit) : `${c} (${unit})`;
};
