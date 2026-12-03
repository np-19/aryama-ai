import { cells, headers, isRuleRow, pipeCells, stripBullet } from './common';

// ```compare
// title / criteria (comma list) / note headers, then rows `Name | v1 | v2 …`.
// The block never marks a winner: a `pick:` line (older replies, or a model that
// still writes one) is read as a header and ignored, so it never becomes a row.
// → {title, criteria:[], note, rows:[[name, v1, …]], warnings}
export function parseCompare(lines) {
  const warnings = [];
  const { h, body } = headers(lines, ['title', 'pick', 'criteria', 'note']);
  const criteria = h.criteria ? cells(h.criteria, ',', { parens: true }).filter(Boolean) : [];
  const rows = [];
  for (const line of body) {
    if (isRuleRow(line)) continue;
    const c = pipeCells(stripBullet(line));
    if (c.length < 2 || !c[0]) { warnings.push(`skipped row "${line.trim()}": expected Name | value | …`); continue; }
    rows.push(c);
  }
  return { title: h.title, criteria, note: h.note, rows, warnings };
}
