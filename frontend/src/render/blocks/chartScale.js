export const isPieType = (type) => type === 'pie' || type === 'donut';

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
