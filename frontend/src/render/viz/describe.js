// Plain-language summary of a chart for screen readers, built from the parsed
// rows so it never disagrees with the picture.
import { fmt } from '../blocks/format';

const v = (n, unit) => (typeof n === 'number' ? `${fmt(n)}${unit ? ` ${unit}` : ''}` : 'missing');
const NAMES = {
  bar: 'Bar chart', line: 'Line chart', area: 'Area chart', pie: 'Pie chart', donut: 'Donut chart',
  scatter: 'Scatter chart', bubble: 'Bubble chart', combo: 'Bar and line chart', waterfall: 'Waterfall chart', funnel: 'Funnel chart'
};

function extent(values) {
  const nums = values.filter((x) => typeof x === 'number');
  return nums.length ? [Math.min(...nums), Math.max(...nums)] : null;
}

export function describeChart(model) {
  const { type = 'bar', title, unit, columns = [], rows = [], band, totals = [], textColumns = [] } = model || {};
  const parts = [`${NAMES[type] || 'Chart'}${title ? `: ${title}` : ''}.`];
  if (!rows.length) return parts.join(' ');
  if (type === 'scatter' || type === 'bubble') {
    const numeric = columns.map((_, i) => i).filter((i) => i > 0 && !textColumns.includes(i));
    const [xi, yi] = numeric;
    parts.push(`${rows.length} points.`);
    for (const i of [xi, yi]) {
      const e = i ? extent(rows.map((r) => r[i])) : null;
      if (e) parts.push(`${columns[i]} from ${fmt(e[0])} to ${fmt(e[1])}.`);
    }
  } else if (type === 'waterfall') {
    parts.push(rows.map((r, i) => `${r[0]} ${totals.includes(i) || i === 0 ? v(r[1], unit) : `${r[1] > 0 ? '+' : ''}${v(r[1], unit)}`}`).join(', ') + '.');
  } else if (type === 'funnel') {
    const first = rows[0]?.[1];
    parts.push(rows.map((r) => `${r[0]} ${v(r[1], unit)}${typeof first === 'number' && first > 0 && typeof r[1] === 'number' ? ` (${Math.round((r[1] / first) * 100)}%)` : ''}`).join(', ') + '.');
  } else {
    const series = columns.slice(1);
    const shown = rows.slice(0, 24);
    parts.push(shown.map((r) => `${r[0]}: ${series.map((s, i) => `${series.length > 1 ? `${s} ` : ''}${v(r[i + 1], unit)}`).join(', ')}`).join('; ') + (rows.length > shown.length ? `; and ${rows.length - shown.length} more rows.` : '.'));
  }
  if (band) parts.push(`Shaded range ${fmt(band.from)} to ${fmt(band.to)}${band.label ? ` (${band.label})` : ''}.`);
  return parts.join(' ');
}
