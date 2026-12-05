import { describe, expect, it } from 'vitest';
import { parseChart } from '../formats/chart';
import { band, leastSquares, linear, niceDomain, overlap, padded, tickStep } from './scale';
import { comboLayout, funnelStages, scatterLayout, waterfallSteps } from './layout';
import { axisTitle, wrapLabels } from './style';
import { describeChart } from './describe';

const chart = (type, text) => parseChart(text.trim().split('\n'), type);

describe('viz scales', () => {
  it('picks round tick steps', () => {
    expect(tickStep(100, 5)).toBe(20);
    expect(tickStep(9, 5)).toBe(2);
    expect(tickStep(0.3, 5)).toBe(0.05);
  });

  it('builds round domains and ticks', () => {
    expect(niceDomain(3, 97)).toEqual({ lo: 0, hi: 100, ticks: [0, 20, 40, 60, 80, 100] });
    expect(niceDomain(3.6, 4.7, { zero: false })).toMatchObject({ lo: 3.6, hi: 4.8 });
    expect(niceDomain(-45, 120).ticks.at(0)).toBeLessThanOrEqual(-45);
    expect(niceDomain(5, 5, { zero: false }).hi).toBeGreaterThan(5);
    expect(niceDomain(NaN, Infinity)).toMatchObject({ lo: 0, hi: 1 });
    expect(niceDomain(0.1, 0.3, { zero: false }).ticks.every((t) => String(t).length < 6)).toBe(true);
  });

  it('maps values to pixels and back', () => {
    const y = linear([0, 100], [200, 0]);
    expect(y(25)).toBe(150);
    expect(y.invert(50)).toBe(75);
    expect(linear([1, 1], [0, 10])(5)).toBe(0);
  });

  it('splits a range into slots', () => {
    const s = band(4, [0, 400], 0.5);
    expect(s.step).toBe(100);
    expect(s.width).toBe(50);
    expect(s.start(1)).toBe(125);
    expect(s.center(3)).toBe(350);
    expect(s.index(399)).toBe(3);
    expect(band(0, [0, 1]).index(0)).toBe(-1);
  });

  it('fits a least-squares line', () => {
    const fit = leastSquares([[0, 1], [1, 3], [2, 5]]);
    expect(fit.slope).toBeCloseTo(2);
    expect(fit.intercept).toBeCloseTo(1);
    expect(fit.r).toBeCloseTo(1);
    expect(leastSquares([[1, 1], [1, 2]])).toBeNull();
  });

  it('measures overlap and padding', () => {
    expect(overlap([20, 30], [18, 31])).toBe(1);
    expect(overlap([20, 30], [100, 700])).toBe(0);
    expect(padded(0, 100, 0.1)).toEqual([-10, 110]);
  });
});

describe('viz layouts', () => {
  it('reads scatter points, groups and sizes', () => {
    const m = chart('bubble', `
name, price, rating, sales, segment
A, 10, 4.1, 300, budget
B, 25, 4.6, 120, premium
C, 12, n/a, 50, budget
D, 14, 3.8, , budget`);
    const { groups, points, si, gi } = scatterLayout(m);
    expect(m.textColumns).toEqual([4]);
    expect(groups).toEqual(['budget', 'premium']);
    expect(points.map((p) => p.label)).toEqual(['A', 'B', 'D']);
    expect([si, gi]).toEqual([3, 4]);
    expect(points[2].size).toBeNull();
  });

  it('warns when a scatter has no y column', () => {
    expect(chart('scatter', 'name, x\na, 1\nb, 2').warnings).toContain('a scatter chart needs an x and a y column');
  });

  it('assigns combo series to bars, lines and axes', () => {
    const m = chart('combo', `
bars: Revenue
right: margin
band: 20..30 Target
month, revenue, cost, margin
Jan, 100, 60, 22`);
    expect(comboLayout(m).map((s) => `${s.name}:${s.kind}:${s.axis}`)).toEqual(['revenue:bar:left', 'cost:line:left', 'margin:line:right']);
    expect(m.band).toEqual({ from: 20, to: 30, label: 'Target' });
    expect(comboLayout(chart('combo', 'm, a, b\nx, 1, 2')).map((s) => s.kind)).toEqual(['bar', 'line']);
  });

  it('warns about unknown combo series and misplaced headers', () => {
    expect(chart('combo', 'bars: nope\nm, a\nx, 1').warnings).toContain('bars: no column named "nope"');
    expect(chart('line', 'right: a\nm, a\nx, 1').warnings).toContain('bars and right apply to combo charts');
    expect(chart('line', 'band: high\nm, a\nx, 1').warnings[0]).toMatch(/not a range/);
  });

  it('builds waterfall steps with totals', () => {
    const m = chart('waterfall', `
item, change
Revenue, 120
COGS, -45
Gross, =
Opex, n/a
Other, 5
Net, total`);
    expect(m.totals).toEqual([2, 5]);
    expect(m.rows.map((r) => r[1])).toEqual([120, -45, 75, null, 5, 80]);
    const steps = waterfallSteps(m);
    expect(steps.map((s) => s.kind)).toEqual(['total', 'down', 'total', 'missing', 'up', 'total']);
    expect(steps[1]).toMatchObject({ from: 120, to: 75 });
    expect(steps[4]).toMatchObject({ from: 75, to: 80 });
    expect(m.warnings).toEqual(['No numeric values for "Opex".']);
  });

  it('computes funnel shares', () => {
    const stages = funnelStages(chart('funnel', 'stage, n\nVisit, 1000\nSignup, 250\nPaid, 2'));
    expect(stages.map((s) => s.ofFirst)).toEqual(['100%', '25%', '<1%']);
    expect(stages.map((s) => s.ofPrevious)).toEqual([null, '25%', '<1%']);
  });

  it('reads band headers in several spellings and from JSON', () => {
    expect(chart('line', 'band: 5 to 9\nx, y\na, 1').band).toEqual({ from: 5, to: 9 });
    expect(chart('line', 'band: 9..5 | Normal\nx, y\na, 1').band).toEqual({ from: 5, to: 9, label: 'Normal' });
    const j = parseChart(['{"type":"combo","band":{"from":1,"to":2,"label":"ok"},"bars":["a"],"data":[{"m":"x","a":1,"b":2}]}']);
    expect(j).toMatchObject({ type: 'combo', band: { from: 1, to: 2, label: 'ok' }, bars: ['a'] });
  });
});

describe('viz text helpers', () => {
  it('wraps labels into two lines or gives up', () => {
    expect(wrapLabels(['Cost of goods', 'Revenue'], 80)).toEqual([['Cost of', 'goods'], ['Revenue']]);
    expect(wrapLabels(['A very long label indeed here'], 60)[0]).toHaveLength(2);
    expect(wrapLabels(['x'], 30)).toBeNull();
  });

  it('titles axes without repeating the unit', () => {
    expect(axisTitle('growth', '% growth')).toBe('% growth');
    expect(axisTitle('rating', 'stars')).toBe('rating (stars)');
    expect(axisTitle('rating')).toBe('rating');
  });

  it('describes every chart type in words', () => {
    expect(describeChart(chart('funnel', 'title: F\nstage, n\nA, 100\nB, 50'))).toBe('Funnel chart: F. A 100 (100%), B 50 (50%).');
    expect(describeChart(chart('waterfall', 'unit: k\ni, c\nStart, 10\nCut, -4\nEnd, ='))).toBe('Waterfall chart. Start 10 k, Cut -4 k, End 6 k.');
    expect(describeChart(chart('scatter', 'n, x, y\na, 1, 5\nb, 3, 9'))).toBe('Scatter chart. 2 points. x from 1 to 3. y from 5 to 9.');
    expect(describeChart(chart('line', 'band: 1..2\nm, a, b\nJan, 1, n/a'))).toBe('Line chart. Jan: a 1, b missing. Shaded range 1 to 2.');
  });
});
