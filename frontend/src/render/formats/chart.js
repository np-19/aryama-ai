import { cells, HEADER, headers, isRuleRow, looksLikeJSON, num, pipeCells, str, tryJSON } from './common';

export const CHART_TYPES = ['bar', 'line', 'area', 'pie'];

// ```chart bar|line|area|pie
// title / unit / subtitle headers, then CSV: first row = column names, first column = label.
// → {type, title, subtitle, unit, columns:[label, ...series], rows:[[label, n|null, ...]], warnings}
export function parseChart(lines, arg = '') {
  const warnings = [];
  const pickType = (t) => {
    const v = String(t || '').trim().toLowerCase();
    if (!v) return 'bar';
    if (CHART_TYPES.includes(v)) return v;
    warnings.push(`unknown chart type "${v}", using bar`);
    return 'bar';
  };

  if (looksLikeJSON(lines)) {
    const j = tryJSON(lines);
    if (!j || Array.isArray(j)) return { type: pickType(arg), columns: [], rows: [], warnings: j ? ['JSON must be an object'] : [] };
    const data = Array.isArray(j.data) ? j.data.filter((d) => d && typeof d === 'object') : [];
    const x = str(j.x) || (data[0] && Object.keys(data[0])[0]);
    let ys = [].concat(j.y ?? []).map(str).filter(Boolean);
    if (!ys.length && data[0]) ys = Object.keys(data[0]).filter((k) => k !== x);
    const rows = [];
    for (const d of data) {
      const vals = ys.map((y) => num(d[y]));
      if (vals.every((v) => v === null)) { warnings.push('skipped a data row with no numbers'); continue; }
      rows.push([str(d[x]) ?? '', ...vals]);
    }
    return { type: pickType(j.type || arg), title: str(j.title), subtitle: str(j.subtitle), unit: str(j.unit), columns: x ? [x, ...ys] : [], rows, warnings };
  }

  const { h, body } = headers(lines, ['title', 'unit', 'subtitle', 'type']);
  const data = body.filter((l) => {
    if (isRuleRow(l)) return false;
    // `key: value` with no separator is a header this block doesn't know: ignore it.
    if (HEADER.test(l) && !/[,|]/.test(l)) { warnings.push(`ignored unknown line "${l.trim()}"`); return false; }
    return true;
  });
  const [first, ...rest] = data;
  // Small models sometimes use | instead of commas.
  const split = first && first.includes('|') && !first.includes(',') ? pipeCells : (l) => cells(l, ',');
  const columns = first ? split(first) : [];
  const rows = [];
  for (const line of rest) {
    const c = split(line);
    if (c.length > columns.length) warnings.push(`row "${line.trim()}" has more cells than columns`);
    const vals = columns.slice(1).map((_, i) => num(c[i + 1]));
    if (vals.every((v) => v === null)) { warnings.push(`skipped row "${line.trim()}": no numbers`); continue; }
    rows.push([c[0] ?? '', ...vals]);
  }
  if (columns.length && columns.length < 2) warnings.push('a chart needs a label column and at least one value column');
  return { type: pickType(arg || h.type), title: h.title, subtitle: h.subtitle, unit: h.unit, columns, rows, warnings };
}
