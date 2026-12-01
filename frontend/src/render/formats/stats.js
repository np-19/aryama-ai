import { headers, pipeCells, stripBullet } from './common';

// ```stats
// title header, then rows `Label: value | note`.
// → {title, items:[{label, value, note}], warnings}
export function parseStats(lines) {
  const warnings = [];
  const { h, body } = headers(lines, ['title']);
  const items = [];
  for (const raw of body) {
    const line = stripBullet(raw);
    const i = line.indexOf(':');
    const label = i > 0 ? line.slice(0, i).replace(/\*\*/g, '').trim() : '';
    const [value, note] = i > 0 ? pipeCells(line.slice(i + 1)) : [];
    if (!label || !value) { warnings.push(`skipped row "${raw.trim()}": expected Label: value | note`); continue; }
    items.push({ label, value, note: note || undefined });
  }
  return { title: h.title, items, warnings };
}
