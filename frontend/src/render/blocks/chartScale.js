// Y axis scale for ChartBlock (kept apart so the component file only exports components).

// 3 × 0.2 = 0.6000000000000001: round off float noise.
const clean = (v) => Number(v.toPrecision(12));

function niceStep(v) {
  const p = 10 ** Math.floor(Math.log10(v));
  for (const m of [1, 2, 2.5, 5, 10]) if (m * p >= v) return m * p;
  return 10 * p;
}

// Y axis range and ticks: round steps (1, 2, 2.5, 5 × 10^n), three to five of them.
// All-positive data starts at 0 unless `zero: false` and values sit in a tight band.
export function yScale(values, { zero = true } = {}) {
  if (!zero && values.length >= 2) {
    const rawMin = Math.min(...values);
    const rawMax = Math.max(...values);
    if (rawMin > 0 && rawMax > rawMin && (rawMax - rawMin) / rawMax < 0.35) {
      const step = niceStep((rawMax - rawMin) / 4);
      const lo = Math.max(0, Math.floor(rawMin / step) * step);
      const hi = Math.ceil(rawMax / step) * step;
      const ticks = [];
      for (let t = lo; t <= hi + step / 2; t += step) ticks.push(clean(Math.round(t / step) * step));
      return { lo, hi, ticks };
    }
  }
  const min = Math.min(0, ...values);
  const max = Math.max(0, ...values);
  if (min >= 0) {
    const top = max || 1;
    const step = niceStep(top / 5);
    const hi = Math.ceil(top / step) * step;
    const ticks = [];
    for (let t = 0; t <= hi + step / 2; t += step) ticks.push(clean(Math.round(t / step) * step));
    return { lo: 0, hi, ticks };
  }
  if (max <= 0) {
    const { hi, ticks } = yScale(values.map((v) => -v));
    return { lo: -hi, hi: 0, ticks: ticks.map((t) => (t ? -t : 0)).reverse() };
  }
  const step = niceStep((max - min) / 5);
  const lo = Math.floor(min / step) * step;
  const hi = Math.ceil(max / step) * step;
  const ticks = [];
  for (let t = lo; t <= hi + step / 2; t += step) ticks.push(clean(Math.round(t / step) * step));
  return { lo, hi, ticks };
}

// More than MAX_SLICES: the smallest go into one "Other" slice (last), so the pie
// never ends in a run of slivers. Row order is kept, since it can be meaningful
// (2xx, 3xx, 4xx…). The TABLE view still lists every row.
const MAX_SLICES = 6;

export function pieSlices(rows) {
  const slices = rows
    .map((r) => ({ label: String(r[0] ?? ''), value: r[1] }))
    .filter((s) => typeof s.value === 'number' && s.value > 0);
  if (slices.length <= MAX_SLICES) return slices;
  const keep = new Set(
    slices
      .map((s, i) => [s.value, i])
      .sort((a, b) => b[0] - a[0])
      .slice(0, MAX_SLICES - 1)
      .map(([, i]) => i)
  );
  const rest = slices.filter((_, i) => !keep.has(i));
  return [
    ...slices.filter((_, i) => keep.has(i)),
    { label: `Other (${rest.length})`, value: rest.reduce((a, s) => a + s.value, 0), other: true }
  ];
}
