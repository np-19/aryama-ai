// Data layouts for the viz charts: pure functions over the parsed model.

// ```chart scatter|bubble — label, x, y[, size][, group]. Text columns are groups:
// each gets a colour and a shape. A third number column sizes the points.
export function scatterLayout(model) {
  const { columns = [], rows = [], textColumns = [] } = model;
  const numeric = columns.map((_, i) => i).filter((i) => i > 0 && !textColumns.includes(i));
  const [xi, yi, si] = numeric;
  const gi = textColumns[0];
  const groups = [];
  const points = [];
  rows.forEach((row, index) => {
    const x = row[xi];
    const y = row[yi];
    if (typeof x !== 'number' || typeof y !== 'number') return;
    const group = gi ? row[gi] ?? '—' : null;
    if (group !== null && !groups.includes(group)) groups.push(group);
    points.push({ index, label: String(row[0] ?? ''), x, y, size: si ? row[si] : null, group });
  });
  return { xi, yi, si, gi, groups, points };
}

// ```chart combo — bars and lines over the same categories. `bars:` names the bar
// series (default: the first), the rest are lines. `right:` puts series on a second
// axis with `right_unit:`. `band:` shades a y range on the axis it fits.
export function comboLayout(model) {
  const { columns = [], bars, right = [] } = model;
  const series = columns.slice(1).map((name, i) => ({ name: String(name), col: i + 1 }));
  const barNames = bars && bars.length ? bars : series.length > 1 ? [series[0].name] : series.map((s) => s.name);
  for (const s of series) {
    s.kind = barNames.includes(s.name) ? 'bar' : 'line';
    s.axis = right.includes(s.name) && right.length < series.length ? 'right' : 'left';
  }
  return series;
}

// ```chart waterfall — label, change. The first row is the starting value; a
// row written `=` (or total) shows the running total. Increases use --ok,
// decreases are hatched --danger (ink in the mono palette), totals are --muted.
export function waterfallSteps(model) {
  const { rows = [], totals = [] } = model;
  const steps = [];
  let running = 0;
  rows.forEach((row, i) => {
    const v = row[1];
    const label = String(row[0] ?? '');
    if (totals.includes(i) || i === 0) {
      const value = totals.includes(i) ? running : typeof v === 'number' ? v : 0;
      running = value;
      steps.push({ label, kind: 'total', from: 0, to: value, change: value, total: value, missing: typeof v !== 'number' && !totals.includes(i) });
      return;
    }
    if (typeof v !== 'number') {
      steps.push({ label, kind: 'missing', from: running, to: running, change: null, total: running, missing: true });
      return;
    }
    steps.push({ label, kind: v >= 0 ? 'up' : 'down', from: running, to: running + v, change: v, total: running + v });
    running += v;
  });
  return steps;
}

// ```chart funnel — stage, count (first series). Centred bars sized to the first
// stage, joined by tapered connectors; each stage shows its share of the first.
export function funnelStages(model) {
  const rows = model.rows || [];
  const first = rows.find((r) => typeof r[1] === 'number')?.[1];
  return rows.map((row, i) => {
    const value = row[1];
    const prev = rows.slice(0, i).reverse().find((r) => typeof r[1] === 'number')?.[1];
    return { label: String(row[0] ?? ''), value, ofFirst: pct(value, first), ofPrevious: i ? pct(value, prev) : null };
  });
}

export const pct = (part, whole) => {
  if (typeof part !== 'number' || typeof whole !== 'number' || whole <= 0) return null;
  const p = (part / whole) * 100;
  return p > 0 && p < 1 ? '<1%' : `${Math.round(p)}%`;
};
