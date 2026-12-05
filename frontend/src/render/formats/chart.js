import { cells, HEADER, headers, isRuleRow, looksLikeJSON, num, pipeCells, str, tryJSON } from './common';

export const CHART_TYPES = ['bar', 'line', 'area', 'pie', 'donut', 'scatter', 'bubble', 'combo', 'waterfall', 'funnel'];

const HEADERS = ['title', 'unit', 'subtitle', 'type', 'band', 'bars', 'right', 'right_unit', 'trend'];
// A waterfall cell that asks for the running total instead of a change.
const TOTAL_CELL = /^(=|total|subtotal|sum)$/i;

// ```chart bar|line|area|pie|donut|scatter|bubble|combo|waterfall|funnel
// title / unit / subtitle headers, then CSV: first row = column names, first column = label.
// Extra headers: band (lo..hi label, a shaded y range), bars / right (combo series
// drawn as bars / on a right axis), right_unit, trend (scatter least-squares line).
// → {type, title, subtitle, unit, columns:[label, ...series], rows:[[label, n|null, ...]], warnings}
//   plus band {from, to, label}, bars [names], right [names], rightUnit, trend,
//   totals [row indices] (waterfall rows written as `=`, filled with the running total),
//   textColumns [column indices] (scatter group columns, kept as text).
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
    const type = pickType(j.type || arg);
    const columns = x ? [x, ...ys] : [];
    const raw = data.map((d) => [str(d[x]) ?? '', ...ys.map((y) => d[y])]);
    const extra = { band: j.band, bars: j.bars, right: j.right, right_unit: j.right_unit ?? j.rightUnit, trend: j.trend };
    return { type, title: str(j.title), subtitle: str(j.subtitle), unit: str(j.unit), columns, ...finishRows(type, columns, raw, warnings), ...extras(type, columns, extra, warnings), warnings };
  }

  const { h, body } = headers(lines, HEADERS);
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
  const raw = rest.map((line) => {
    const c = fit(line, columns.length);
    if (c.length > columns.length) warnings.push(`row "${line.trim()}" has more cells than columns`);
    return c;
  });
  const type = pickType(arg || h.type);
  if (columns.length && columns.length < 2) warnings.push('a chart needs a label column and at least one value column');
  return { type, title: h.title, subtitle: h.subtitle, unit: h.unit, columns, ...finishRows(type, columns, raw, warnings), ...extras(type, columns, h, warnings), warnings };
}

const isBlank = (v) => v === null || v === undefined || String(v).trim() === '';

// Raw cells → typed rows. Scatter group columns stay text; waterfall `=` rows get
// the running total.
function finishRows(type, columns, raw, warnings) {
  const scatter = type === 'scatter' || type === 'bubble';
  const textColumns = [];
  if (scatter) {
    for (let i = 1; i < columns.length; i++) {
      const filled = raw.map((c) => c[i]).filter((v) => !isBlank(v));
      if (filled.length && filled.every((v) => num(v) === null)) textColumns.push(i);
    }
  }
  const waterfall = type === 'waterfall';
  const rows = [];
  const totals = [];
  for (const c of raw) {
    const label = c[0] ?? '';
    const total = waterfall && TOTAL_CELL.test(String(c[1] ?? '').trim());
    const vals = columns.slice(1).map((_, k) => {
      const v = c[k + 1];
      if (textColumns.includes(k + 1)) return isBlank(v) ? null : String(v).trim();
      return num(v);
    });
    const numeric = vals.filter((v, k) => !textColumns.includes(k + 1));
    if (!total && numeric.every((v) => v === null)) {
      if (!label) {
        warnings.push('Skipped a row with no label or numbers.');
        continue;
      }
      warnings.push(`No numeric values for "${label}".`);
    }
    if (total) totals.push(rows.length);
    rows.push([label, ...vals]);
  }
  if (waterfall) {
    let running = 0;
    rows.forEach((row, i) => {
      if (totals.includes(i)) row[1] = running;
      else if (typeof row[1] === 'number') running += row[1];
    });
    if (columns.length > 2) warnings.push('a waterfall plots the first value column only');
  }
  if (scatter && columns.length - 1 - textColumns.length < 2) warnings.push('a scatter chart needs an x and a y column');
  return { rows, ...(totals.length ? { totals } : {}), ...(textColumns.length ? { textColumns } : {}) };
}

// `band: 60..80 Target` → {from: 60, to: 80, label: 'Target'}.
export function parseBand(v) {
  if (v && typeof v === 'object') {
    const from = num(v.from ?? v[0]);
    const to = num(v.to ?? v[1]);
    return from === null || to === null ? null : { from: Math.min(from, to), to: Math.max(from, to), label: str(v.label) };
  }
  const m = String(v ?? '').trim().match(/^(-?[\d.,]+)\s*(?:\.\.|–|—|to|-)\s*(-?[\d.,]+)\s*(.*)$/i);
  if (!m) return null;
  const from = num(m[1]);
  const to = num(m[2]);
  if (from === null || to === null) return null;
  return { from: Math.min(from, to), to: Math.max(from, to), label: m[3].replace(/^[|:,-]\s*/, '').trim() || undefined };
}

// Series names in a header (`bars: Revenue, Cost`) matched to columns, case-insensitive.
function seriesList(v, columns, key, warnings) {
  const names = (Array.isArray(v) ? v : String(v ?? '').split(',')).map((x) => String(x ?? '').trim()).filter(Boolean);
  const out = [];
  for (const name of names) {
    const hit = columns.slice(1).find((c) => String(c).toLowerCase() === name.toLowerCase());
    if (hit === undefined) warnings.push(`${key}: no column named "${name}"`);
    else if (!out.includes(hit)) out.push(hit);
  }
  return out;
}

function extras(type, columns, h, warnings) {
  const out = {};
  if (!isBlank(h.band) || (h.band && typeof h.band === 'object')) {
    const band = parseBand(h.band);
    if (band) out.band = band;
    else warnings.push(`band "${h.band}" is not a range like 60..80`);
  }
  if (!isBlank(h.bars) || Array.isArray(h.bars)) out.bars = seriesList(h.bars, columns, 'bars', warnings);
  if (!isBlank(h.right) || Array.isArray(h.right)) out.right = seriesList(h.right, columns, 'right', warnings);
  if (str(h.right_unit)) out.rightUnit = str(h.right_unit);
  if (!isBlank(h.trend) && !/^(no|off|false|0|none)$/i.test(String(h.trend).trim())) out.trend = true;
  if ((out.bars || out.right) && type !== 'combo') warnings.push('bars and right apply to combo charts');
  return out;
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
