import { num } from '../formats/common';

// Display helpers shared by the display blocks.

export const fmt = (n) => {
  if (typeof n !== 'number' || !Number.isFinite(n)) return '';
  if (n === 0) return '0';
  const abs = Math.abs(n);
  const maxFrac = abs < 1 ? Math.min(6, Math.max(2, -Math.floor(Math.log10(abs)) + 1)) : 2;
  return n.toLocaleString('en-US', { maximumFractionDigits: maxFrac });
};

export const cellText = (v) =>
  typeof v === 'number' ? fmt(v) : v === null || v === undefined ? '' : String(v);

// A column is numeric when it has at least one value and every non-empty cell is a number.
export function isNumericColumn(rows, c) {
  let seen = false;
  for (const row of rows) {
    const v = row[c];
    if (v === null || v === undefined || String(v).trim() === '') continue;
    if (num(v) === null) return false;
    seen = true;
  }
  return seen;
}

// Compare two cells: numbers numerically, text with localeCompare. Empty cells sort last
// in either direction (the caller applies the direction to the rest).
export function compareCells(a, b) {
  const ea = a === null || a === undefined || String(a).trim() === '';
  const eb = b === null || b === undefined || String(b).trim() === '';
  if (ea || eb) return ea === eb ? 0 : ea ? Infinity : -Infinity;
  const na = num(a);
  const nb = num(b);
  if (na !== null && nb !== null) return na - nb;
  return String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: 'base' });
}
