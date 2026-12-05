import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MessageContent } from '../MessageContent';
import { BLOCK_RENDERERS } from '.';
import { ChartBlock } from './ChartBlock';
import { fmt } from './format';
import { CompareBlock } from './CompareBlock';
import { StatsBlock } from './StatsBlock';
import { TimelineBlock } from './TimelineBlock';
import { CHART, COMPARE, STATS, TIMELINE } from '../__fixtures__/samples';

const F = '```';
const block = (container) => container.querySelector('section.ledger-block');
const countPath = (path, command) => (path.getAttribute('d').match(new RegExp(command, 'g')) || []).length;
const renderBlock = (text) => {
  const utils = render(<MessageContent content={text} />);
  return { ...utils, sec: block(utils.container) };
};

beforeAll(async () => {
  const { sec, unmount } = renderBlock(CHART);
  await within(sec).findByRole('img', { name: 'p95 latency by concurrent users' }, { timeout: 4000 });
  unmount();
});

const BAR = `${F}chart bar
title: Throughput by index type
unit: q/s
index, keyword, vector
None, 2100, 85
IVFFlat, 2080, 1310
HNSW, 2050, 1940
${F}`;

const PIE = `${F}chart pie
title: Storage by table
table, MB
notes, 420
embeddings, 610
tags, 12
${F}`;

const AREA = `${F}chart area
title: Daily signups
day, signups
Mon, 12
Tue, 18
Wed, 9
${F}`;

describe('display block registry', () => {
  it('registers the four display blocks', () => {
    expect(BLOCK_RENDERERS.chart).toBe(ChartBlock);
    expect(BLOCK_RENDERERS.compare).toBe(CompareBlock);
    expect(BLOCK_RENDERERS.stats).toBe(StatsBlock);
    expect(BLOCK_RENDERERS.timeline).toBe(TimelineBlock);
  });
});

describe('ChartBlock', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('draws one line per series with a point for every value', () => {
    const { sec } = renderBlock(CHART);
    expect(sec).toHaveAttribute('data-kind', 'chart');
    expect(within(sec).getByTestId('block-status')).toHaveTextContent('6 points · 2 series');
    const lines = sec.querySelectorAll('.recharts-line-curve');
    expect(lines).toHaveLength(2);
    expect(countPath(lines[0], 'L')).toBe(5);
    expect(sec.querySelectorAll('[data-mark="point"]')).toHaveLength(12);
    // Second series is dashed so it doesn't depend on colour.
    expect(lines[0]).toHaveAttribute('stroke-dasharray', 'none');
    expect(lines[1]).toHaveAttribute('stroke-dasharray', '6 4');
    // The unit is an axis caption above the y ticks, not a legend entry.
    expect(sec.querySelector('[data-unit]')).toHaveTextContent('ms');
    expect(sec).not.toHaveTextContent('unit:');
    expect(within(sec).getByRole('img', { name: 'p95 latency by concurrent users' })).toBeInTheDocument();
  });

  it('draws grouped bars, one per value', () => {
    const { sec } = renderBlock(BAR);
    expect(sec.querySelectorAll('[data-mark="bar"]')).toHaveLength(6);
    expect(sec).toHaveTextContent('keyword');
    expect(sec).toHaveTextContent('vector');
  });

  it('draws a filled area beneath the trace and keeps each value visible', () => {
    const { sec } = renderBlock(AREA);
    expect(sec.querySelector('.recharts-area-area')).toHaveAttribute('fill-opacity', '0.14');
    expect(sec.querySelector('.recharts-area-curve')).not.toBeNull();
    expect(sec.querySelectorAll('[data-mark="point"]')).toHaveLength(3);
  });

  it('draws a solid pie with a total row in the legend and no ring total', () => {
    const { sec } = renderBlock(PIE);
    expect(sec.querySelectorAll('.recharts-pie-sector')).toHaveLength(3);
    expect(within(sec).queryByTestId('donut-total')).toBeNull();
    expect(within(sec).getByTestId('pie-total')).toHaveTextContent('1,042');
    expect(sec).toHaveTextContent('610 · 59%');
  });

  it('draws a donut with one slice per row, center total, no duplicate unit footer, and visible <1% slices', () => {
    const { sec } = renderBlock(PIE.replace('chart pie', 'chart donut'));
    expect(sec.querySelectorAll('.recharts-pie-sector')).toHaveLength(3);
    expect(within(sec).getByTestId('block-status')).toHaveTextContent('3 slices');
    expect(within(sec).getByTestId('donut-total')).toHaveTextContent('1,042');
    expect(sec).toHaveTextContent('embeddings');
    expect(sec).toHaveTextContent('610 · 59%');
    expect(sec).not.toHaveTextContent('unit:');

    const mix = renderBlock(`${F}chart donut\ntitle: Mix\nunit: requests\nstatus, count\n2xx, 38500\n4xx, 2400\n5xx, 300\n${F}`);
    expect(mix.sec).not.toHaveTextContent('unit: requests');
    expect(mix.sec.querySelectorAll('.recharts-pie-sector')).toHaveLength(3);
    expect(mix.sec).toHaveTextContent('300 · <1%');
  });

  it('supports keyboard arrow scrubbing on charts', () => {
    const { sec } = renderBlock(CHART);
    const svg = sec.querySelector('svg[role="img"]');
    expect(svg).toHaveAttribute('tabindex', '0');
    fireEvent.keyDown(svg, { key: 'ArrowRight' });
    expect(within(sec).getByTestId('chart-readout')).toHaveTextContent('25');
    fireEvent.keyDown(svg, { key: 'End' });
    expect(within(sec).getByTestId('chart-readout')).toHaveTextContent('800');
    fireEvent.keyDown(svg, { key: 'Escape' });
    expect(within(sec).queryByTestId('chart-readout')).toBeNull();
  });

  it('draws horizontal bars for single-series rankings and shows their values', () => {
    const ranking = `${F}chart bar\ntitle: Revenue\nunit: B\ncompany, rev\nAcme, 4.2\nUmbrella, 5.6\nInitech, 1.8\n${F}`;
    const { sec } = renderBlock(ranking);
    expect(sec.querySelectorAll('[data-mark="bar"]')).toHaveLength(3);
    expect(sec).toHaveTextContent('5.6 B');

    expect(sec.querySelectorAll('.recharts-yAxis-tick-labels .recharts-cartesian-axis-tick-value')).toHaveLength(3);
  });

  it('preserves small decimals in fmt() and allows bounded line scales', () => {
    expect(fmt(0.004)).toBe('0.004');
    expect(fmt(0.0025)).toBe('0.0025');
    expect(fmt(0)).toBe('0');
    const { sec } = renderBlock(`${F}chart line\nMonth,Revenue\nJan,71\nFeb,73\nMar,76\n${F}`);
    const ticks = [...sec.querySelectorAll('.recharts-yAxis-tick-labels .recharts-cartesian-axis-tick-value')];
    expect(ticks.length).toBeGreaterThan(1);
    expect(ticks.every((tick) => Number(tick.textContent) > 0)).toBe(true);
  });

  it('toggles between chart and table', async () => {
    const user = userEvent.setup();
    const { sec } = renderBlock(CHART);
    await user.click(within(sec).getByRole('button', { name: 'Table' }));
    expect(sec.querySelector('svg[role="img"]')).toBeNull();
    const table = within(sec).getByRole('table');
    expect(within(table).getAllByRole('row')).toHaveLength(7);
    await user.click(within(sec).getByRole('button', { name: 'Chart' }));
    expect(sec.querySelectorAll('.recharts-line-curve')).toHaveLength(2);
  });

  it.each(['line', 'area'])('leaves gaps for missing values in a %s chart and lists them in the table', (type) => {
    const { sec } = renderBlock(`${F}chart ${type}\nMonth,Revenue\nJan,100\nFeb,200\nMar,not available\nApr,400\nMay,500\n${F}`);
    expect(within(sec).getByText(/1 missing value/)).toBeVisible();
    const path = sec.querySelector(`.recharts-${type}-curve`);
    expect(countPath(path, 'M')).toBe(2);
    expect(sec.querySelectorAll('[data-mark="point"]')).toHaveLength(4);
    if (type === 'area') expect(countPath(sec.querySelector('.recharts-area-area'), 'M')).toBe(2);
    fireEvent.click(within(sec).getByRole('button', { name: 'Table' }));
    expect(within(sec).getByRole('row', { name: 'Mar Missing' })).toBeVisible();
  });

  it('shows missing values without drawing them as zero or hiding an all-missing table', () => {
    const { sec, unmount } = renderBlock(`${F}chart bar\nMonth,Revenue\nJan,0\nFeb,n/a\n${F}`);
    expect(sec.querySelectorAll('[data-mark="bar"]')).toHaveLength(1);
    fireEvent.keyDown(sec.querySelector('svg[role="img"]'), { key: 'End' });
    expect(within(sec).getByTestId('chart-readout')).toHaveTextContent('Feb · Revenue Missing');
    unmount();
    const allMissing = renderBlock(`${F}chart line\nMonth,Revenue\nFeb,n/a\n${F}`).sec;
    expect(within(allMissing).getByText('No values to plot.')).toBeVisible();
    expect(within(allMissing).getByRole('row', { name: 'Feb Missing' })).toBeVisible();
  });

  it('thins out x labels when the column is narrow', () => {
    const many = `${F}chart bar\nmonth, sales\n${Array.from({ length: 12 }, (_, i) => `M${i + 10}, ${i + 3}`).join('\n')}\n${F}`;
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        disconnect() {}
      }
    );
    let chartWidth = 640;
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function () {
      return { width: this.id === 'recharts_measurement_span' ? this.textContent.length * 9 : chartWidth };
    });
    const wide = renderBlock(many);
    const ticks = '.recharts-xAxis-tick-labels .recharts-cartesian-axis-tick-value';
    expect(wide.sec.querySelectorAll(ticks).length).toBe(12);
    wide.unmount();

    chartWidth = 360;
    const narrow = renderBlock(many);
    const shown = narrow.sec.querySelectorAll(ticks).length;
    expect(shown).toBeGreaterThan(1);
    expect(shown).toBeLessThan(12);
    expect(narrow.sec.querySelector('svg[role="img"]')).toHaveAttribute('width', '360');
  });

  it('plots signed values and keeps zero visible on the axis', () => {
    const { sec } = renderBlock(`${F}chart bar\nx,v\na,-5\nb,7\n${F}`);
    expect(sec.querySelectorAll('[data-mark="bar"]')).toHaveLength(2);
    const ticks = [...sec.querySelectorAll('.recharts-yAxis-tick-labels .recharts-cartesian-axis-tick-value')];
    expect(ticks.map((tick) => Number(tick.textContent))).toContain(0);
    expect(ticks.some((tick) => Number(tick.textContent) < 0)).toBe(true);
  });

  it('shows a placeholder while streaming with no rows', () => {
    const { container } = render(<MessageContent content={`${F}chart line\ntitle: Pending\nusers, p95\n`} isStreaming />);
    expect(block(container)).toHaveTextContent('Waiting for rows…');
  });
});

describe('CompareBlock', () => {
  it('shows every option equally, with no recommended row, and the note', () => {
    const { sec } = renderBlock(COMPARE);
    expect(within(sec).getByTestId('block-status')).toHaveTextContent('3 options');
    // The fixture has `pick: Postgres`; the block ignores it.
    expect(sec.querySelector('[data-pick]')).toBeNull();
    expect(sec.querySelector('.bg-pick-tint')).toBeNull();
    expect(sec).toHaveTextContent('SQLite is fine for a single user.');
    expect(within(sec).getAllByRole('columnheader').map((th) => th.textContent)).toEqual([
      'Option',
      'Vector search',
      'Hosting',
      'Ops effort',
      'Best for'
    ]);
  });

  it('sorts by a column and keeps the pick on the right row', async () => {
    const user = userEvent.setup();
    const { sec } = renderBlock(COMPARE);
    const names = () =>
      within(sec)
        .getAllByRole('row')
        .slice(1)
        .map((r) => r.querySelector('td').firstChild.textContent);

    expect(names()).toEqual(['Postgres', 'MongoDB', 'SQLite']);
    await user.click(within(sec).getByRole('button', { name: 'Option' }));
    expect(names()).toEqual(['MongoDB', 'Postgres', 'SQLite']);
    expect(within(sec).getByRole('columnheader', { name: /Option/ })).toHaveAttribute('aria-sort', 'ascending');
    await user.click(within(sec).getByRole('button', { name: /Option/ }));
    expect(names()).toEqual(['SQLite', 'Postgres', 'MongoDB']);
    await user.click(within(sec).getByRole('button', { name: /Option/ }));
    expect(names()).toEqual(['Postgres', 'MongoDB', 'SQLite']);
    // A `pick:` line (the fixture still has one) marks no row: the user decides.
    expect(sec.querySelector('[data-pick]')).toBeNull();
    expect(sec).not.toHaveTextContent(/\bPick\b/);
  });

  it('sorts numeric columns numerically and right-aligns them', async () => {
    const user = userEvent.setup();
    const text = `${F}compare\ncriteria: Price, Name\nA | $1,200 | x\nB | $90 | y\nC | $300 | z\n${F}`;
    const { sec } = renderBlock(text);
    await user.click(within(sec).getByRole('button', { name: 'Price' }));
    const firstCol = within(sec)
      .getAllByRole('row')
      .slice(1)
      .map((r) => r.querySelector('td').textContent);
    expect(firstCol).toEqual(['B', 'C', 'A']);
    expect(within(sec).getByText('$90').className).toContain('text-right');
    expect(within(sec).getByText('x').className).not.toContain('text-right');
  });
});

describe('StatsBlock', () => {
  it('renders each figure with label, value and note without rainbow squares', () => {
    const { sec } = renderBlock(STATS);
    expect(within(sec).getByTestId('block-status')).toHaveTextContent('4 figures');
    const stats = sec.querySelectorAll('[data-stat]');
    expect(stats).toHaveLength(4);
    expect(stats[1]).toHaveTextContent('Peak throughput');
    expect(stats[1]).toHaveTextContent('1,940 q/s');
    expect(stats[1]).toHaveTextContent('HNSW index');
    expect(sec.querySelector('.stat-mark')).toBeNull();
    expect(sec.querySelector('dl').className).toContain('@[520px]:grid-cols-4');

    const two = renderBlock(`${F}stats\ntitle: Run\np95: 118 ms\nErrors: 0\n${F}`);
    expect(two.sec.querySelector('dl').className).toContain('max-w-[440px]');
  });
});

describe('InlineText in blocks', () => {
  it('renders inline code, bold, italic, and math while keeping currency plain', async () => {
    const cmp = renderBlock(`${F}compare\ncriteria: Ext, Price\nPostgres | \`pgvector\` **native** *fast* $O(\\log n)$ | $90\n${F}`);
    expect(cmp.sec.querySelector('code')).toHaveTextContent('pgvector');
    expect(cmp.sec.querySelector('strong')).toHaveTextContent('native');
    expect(cmp.sec.querySelector('em')).toHaveTextContent('fast');
    expect(cmp.sec).toHaveTextContent('$90');
    const tl = renderBlock(`${F}timeline\nMon | Add \`postgres\` to **compose** | done\n${F}`);
    expect(tl.sec.querySelector('code')).toHaveTextContent('postgres');
    expect(tl.sec.querySelector('strong')).toHaveTextContent('compose');
  });
});

describe('TimelineBlock', () => {
  it('groups by When and marks status', () => {
    const { sec } = renderBlock(TIMELINE);
    expect(within(sec).getByTestId('block-status')).toHaveTextContent('2 of 7 done');
    expect(within(sec).getAllByText(/^(Mon|Tue|Wed|Thu)$/).map((d) => d.textContent)).toEqual([
      'Mon',
      'Tue',
      'Wed',
      'Thu'
    ]);
    expect(sec.querySelectorAll('[data-marker="done"]')).toHaveLength(2);
    expect(sec.querySelectorAll('[data-marker="now"]')).toHaveLength(1);
    expect(sec.querySelectorAll('[data-marker="pending"]')).toHaveLength(4);
    const now = sec.querySelector('li[data-status="now"]');
    expect(now).toHaveTextContent('Copy notes and build embeddings');
    expect(now).toHaveTextContent('NOW');
  });

  it('renders chronological histories as events instead of 0 of N done', () => {
    const history = `${F}timeline\ntitle: Web history\n1969 | ARPANET first message\n1989 | World Wide Web proposed\n${F}`;
    const { sec } = renderBlock(history);
    expect(within(sec).getByTestId('block-status')).toHaveTextContent('2 events');
    expect(sec.querySelectorAll('[data-marker="event"]')).toHaveLength(2);
    expect(sec.querySelectorAll('[data-marker="pending"]')).toHaveLength(0);
  });
});

describe('chart polish', () => {
  it('groups the smallest pie slices into Other past six', () => {
    const rows = ['a, 50', 'b, 40', 'c, 30', 'd, 20', 'e, 10', 'f, 3', 'g, 2', 'h, 1'].join('\n');
    const { sec } = renderBlock(`${F}chart pie\ntitle: Many\nk, v\n${rows}\n${F}`);
    expect(sec.querySelectorAll('.recharts-pie-sector')).toHaveLength(6);
    expect(sec).toHaveTextContent('Other (3)');
    expect(within(sec).getByTestId('block-status')).toHaveTextContent('6 slices');
  });

  it('keeps tiny bars visible and labels few bars with their values', () => {
    const { sec } = renderBlock(`${F}chart bar\ntitle: T\nk, a, b\nx, 2000, 1\ny, 1800, 1500\n${F}`);
    const marks = [...sec.querySelectorAll('[data-mark="bar"] path')];
    expect(marks).toHaveLength(4);
    const heights = marks.map((mark) => Number(mark.getAttribute('d').match(/v\s+(-?[\d.]+)/)[1]));
    expect(Math.min(...heights.map(Math.abs))).toBeGreaterThanOrEqual(2);
    expect(sec.querySelectorAll('[data-value]')).toHaveLength(4);
  });

  it('keeps missing rows last and stable in both table directions', () => {
    const { sec } = renderBlock(`${F}chart line\nPeriod,Total\nFirst,\nSmall,-2\nSecond,\nEqual,-2\nLarge,5\n${F}`);
    fireEvent.click(within(sec).getByRole('button', { name: 'Table' }));
    const sort = within(sec).getByRole('button', { name: 'Total' });
    const labels = () => [...sec.querySelectorAll('tbody tr')].map((row) => row.cells[0].textContent);
    fireEvent.click(sort);
    expect(labels()).toEqual(['Small', 'Equal', 'Large', 'First', 'Second']);
    fireEvent.click(sort);
    expect(labels()).toEqual(['Large', 'Small', 'Equal', 'First', 'Second']);
    fireEvent.click(sort);
    expect(labels()).toEqual(['First', 'Small', 'Second', 'Equal', 'Large']);
  });
});

describe('diff and files blocks', () => {
  it('draws a framed diff with signed rows, and leaves a non-diff fence as code', async () => {
    const { container } = render(
      <MessageContent content={`${F}diff\n--- a/x.js\n+++ b/x.js\n@@ -1,2 +1,2 @@\n keep\n-old\n+new\n${F}\n\n${F}diff\nnot a diff at all\n${F}`} />
    );
    const sec = container.querySelector('.ledger-block[data-kind="diff"]');
    expect(sec.dataset.surface).toBe('framed');
    expect(within(sec).getByTestId('block-status')).toHaveTextContent('+1 −1');
    expect(sec.querySelectorAll('[data-line="add"]')).toHaveLength(1);
    expect(sec.querySelectorAll('[data-line="del"]')).toHaveLength(1);
    expect(container.querySelectorAll('.ledger-block[data-kind="diff"]')).toHaveLength(1);
    expect(await within(container).findByText('not a diff at all', {}, { timeout: 5000 })).toBeInTheDocument();
  });

  it('shows files with a switcher and opens another file', async () => {
    const { container } = render(
      <MessageContent content={`${F}files\ntitle: API\n== package.json\n{}\n== src/index.js\nconsole.log(1)\n${F}`} />
    );
    const sec = await within(container).findByText('API', {}, { timeout: 5000 });
    const block = sec.closest('.ledger-block');
    expect(within(block).getByTestId('block-status')).toHaveTextContent('2 files · 2 lines');
    // 640px in jsdom: the tree is shown.
    await userEvent.click(within(block).getByRole('button', { name: 'index.js' }));
    expect(await within(block).findByText('src/index.js')).toBeInTheDocument();
  });
});
