// Scales and ticks for Aryama's own SVG charts. Pure functions, no DOM.

const clean = (v) => Number(v.toPrecision(12));

// A round step (1, 2, 5 × 10^k) that splits `span` into about `count` parts.
export function tickStep(span, count = 5) {
  const raw = Math.abs(span) / Math.max(1, count);
  if (!Number.isFinite(raw) || raw === 0) return 1;
  const power = 10 ** Math.floor(Math.log10(raw));
  const e = raw / power;
  return (e >= 7.5 ? 10 : e >= 3.5 ? 5 : e >= 1.5 ? 2 : 1) * power;
}

// Round limits and ticks covering [min, max]. `zero` stretches the range to 0, as
// bars need. Non-finite or empty input gives 0..1.
export function niceDomain(min, max, { count = 5, zero = true } = {}) {
  if (!Number.isFinite(min) || !Number.isFinite(max)) { min = 0; max = 1; }
  if (min > max) [min, max] = [max, min];
  if (zero) { min = Math.min(0, min); max = Math.max(0, max); }
  if (min === max) {
    const pad = Math.abs(min) / 2 || 1;
    min = zero && min >= 0 ? 0 : min - pad;
    max += pad;
  }
  let step = tickStep(max - min, count);
  let lo = Math.floor(min / step) * step;
  let hi = Math.ceil(max / step) * step;
  step = tickStep(hi - lo, count);
  lo = Math.floor(min / step) * step;
  hi = Math.ceil(max / step) * step;
  const ticks = [];
  for (let v = lo; v <= hi + step / 2; v += step) ticks.push(clean(v));
  return { lo: clean(lo), hi: clean(hi), ticks };
}

// value → pixel. `.invert` goes back.
export function linear([d0, d1], [r0, r1]) {
  const k = d1 === d0 ? 0 : (r1 - r0) / (d1 - d0);
  const f = (v) => r0 + (v - d0) * k;
  f.invert = (px) => (k ? d0 + (px - r0) / k : d0);
  return f;
}

// `n` equal slots across [r0, r1]; `padding` is the share of each slot left empty.
export function band(n, [r0, r1], padding = 0.28) {
  const step = n > 0 ? (r1 - r0) / n : 0;
  const width = step * (1 - padding);
  return {
    step,
    width,
    start: (i) => r0 + step * i + (step - width) / 2,
    center: (i) => r0 + step * (i + 0.5),
    // Slot under a pixel, clamped; -1 when there are no slots.
    index: (px) => (n > 0 ? Math.max(0, Math.min(n - 1, Math.floor((px - r0) / step))) : -1)
  };
}

// Every k-th label so labels of about `labelPx` pixels don't collide.
export function labelEvery(n, slotPx, labelPx) {
  if (n <= 1 || slotPx <= 0) return 1;
  return Math.max(1, Math.ceil(labelPx / slotPx));
}

// Least-squares line through points [[x, y]]; null with fewer than 2 distinct x.
export function leastSquares(points) {
  const p = points.filter(([x, y]) => Number.isFinite(x) && Number.isFinite(y));
  if (p.length < 2) return null;
  const n = p.length;
  const mx = p.reduce((s, [x]) => s + x, 0) / n;
  const my = p.reduce((s, [, y]) => s + y, 0) / n;
  let sxy = 0;
  let sxx = 0;
  let syy = 0;
  for (const [x, y] of p) { sxy += (x - mx) * (y - my); sxx += (x - mx) ** 2; syy += (y - my) ** 2; }
  if (sxx === 0) return null;
  const slope = sxy / sxx;
  return { slope, intercept: my - slope * mx, r: syy === 0 ? 1 : sxy / Math.sqrt(sxx * syy) };
}

// Share of [a0, a1] covered by [b0, b1] (0..1).
export function overlap([a0, a1], [b0, b1]) {
  const span = a1 - a0;
  if (!(span > 0)) return 0;
  return Math.max(0, Math.min(a1, b1) - Math.max(a0, b0)) / span;
}

// [min, max] widened by `share` of the span on each side (marks at the edge stay whole).
export function padded(min, max, share = 0.05) {
  if (!Number.isFinite(min) || !Number.isFinite(max)) return [min, max];
  const pad = (max - min) * share || Math.abs(max) * share || 1;
  return [min - pad, max + pad];
}
