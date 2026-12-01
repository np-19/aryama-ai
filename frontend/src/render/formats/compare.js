import { cells, headers, isRuleRow, pipeCells, stripBullet } from './common';

// ```compare
// title / pick / criteria (comma list) / note headers, then rows `Name | v1 | v2 …`.
// → {title, pick, pickIndex, criteria:[], note, rows:[[name, v1, …]], warnings}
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
  const pick = h.pick || undefined;
  const pickIndex = pick ? rows.findIndex((r) => r[0].toLowerCase() === pick.toLowerCase()) : -1;
  if (pick && pickIndex === -1 && rows.length) warnings.push(`pick "${pick}" matches no row`);
  return { title: h.title, pick, pickIndex, criteria, note: h.note, rows, warnings };
}
