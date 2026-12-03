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

const CURRENCY = { usd: 'USD', $: 'USD', eur: 'EUR', '€': 'EUR', gbp: 'GBP', '£': 'GBP', inr: 'INR', '₹': 'INR', jpy: 'JPY', '¥': 'JPY' };

// A calculator output (```ui output Label: expr | format): usd/eur/…, %, int,
// 0.00 (fixed decimals), or any other text as a unit after the number.
export function formatCalc(value, format = '') {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  const f = String(format || '').trim();
  const code = CURRENCY[f.toLowerCase()];
  if (code) {
    return value.toLocaleString('en-US', {
      style: 'currency',
      currency: code,
      maximumFractionDigits: Math.abs(value) >= 1000 || code === 'JPY' ? 0 : 2
    });
  }
  if (/^(currency|money|price)$/i.test(f)) {
    return value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
  if (f === '%') return `${fmt(Math.round(value * 100) / 100)}%`;
  if (/^int(eger)?$/i.test(f)) return Math.round(value).toLocaleString('en-US');
  const fixed = f.match(/^0(?:\.(0+))?$/);
  if (fixed) {
    const d = fixed[1]?.length || 0;
    return value.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
  }
  const rounded = Math.abs(value) >= 100 ? Math.round(value) : Math.round(value * 100) / 100;
  return f ? `${fmt(rounded)} ${f}` : fmt(rounded);
}
