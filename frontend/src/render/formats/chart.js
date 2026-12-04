import { cells, HEADER, headers, isRuleRow, looksLikeJSON, num, pipeCells, str, tryJSON } from './common';

export const CHART_TYPES = ['bar', 'line', 'area', 'pie', 'donut'];

// ```chart bar|line|area|pie|donut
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
    const input = Array.isArray(j.data) ? j.data : [];
    const data = input.filter((d) => d && typeof d === 'object' && !Array.isArray(d));
    if (data.length !== input.length) warnings.push('Skipped entries that were not data rows.');
    const x = str(j.x) || (data[0] && Object.keys(data[0])[0]);
    let ys = [].concat(j.y ?? []).map(str).filter(Boolean);
    if (!ys.length && data[0]) ys = Object.keys(data[0]).filter((k) => k !== x);
    const rows = [];
    for (const d of data) {
      const label = str(d[x]) ?? '';
      const vals = ys.map((y) => num(d[y]));
      if (vals.every((v) => v === null)) {
        if (!label) {
          warnings.push('Skipped a row with no label or numbers.');
          continue;
        }
        warnings.push(`No numeric values for "${label}".`);
      }
      rows.push([label, ...vals]);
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
  const usePipes = first && first.includes('|') && !first.includes(',');
  const split = usePipes ? pipeCells : (l) => cells(l, ',');
  // Unquoted thousands separators ("Top 1,000,000", "1,940") split one cell into
  // several. When a line has more cells than its counterpart, retry with digit
  // groups glued back together.
  const fit = (line, width) => {
    const c = split(line);
    if (usePipes || !width || c.length <= width) return c;
    const glued = cells(line.replace(/(\d),(?=\d{3}(?!\d))/g, '$1\u241F'), ',').map((x) => x.replaceAll('\u241F', ','));
    if (glued.length < width) return c;
    warnings.push(`unquoted thousands separator in "${line.trim()}"; quote the cell`);
    return glued;
  };
  const columns = first ? fit(first, typicalWidth(rest.map(split))) : [];
  const rows = [];
  for (const line of rest) {
    const c = fit(line, columns.length);
    if (c.length > columns.length) warnings.push(`row "${line.trim()}" has more cells than columns`);
    const vals = columns.slice(1).map((_, i) => num(c[i + 1]));
    if (vals.every((v) => v === null)) {
      if (!c[0]) {
        warnings.push('Skipped a row with no label or numbers.');
        continue;
      }
      warnings.push(`No numeric values for "${c[0]}".`);
    }
    rows.push([c[0] ?? '', ...vals]);
  }
  if (columns.length && columns.length < 2) warnings.push('a chart needs a label column and at least one value column');
  return { type: pickType(arg || h.type), title: h.title, subtitle: h.subtitle, unit: h.unit, columns, rows, warnings };
}

// Most common cell count among data rows (ties → the wider one); 0 when there are none.
function typicalWidth(rowCells) {
  const counts = new Map();
  for (const c of rowCells) counts.set(c.length, (counts.get(c.length) || 0) + 1);
  let best = 0;
  let bestN = 0;
  for (const [w, n] of counts) if (n > bestN || (n === bestN && w > best)) { best = w; bestN = n; }
  return best;
}
