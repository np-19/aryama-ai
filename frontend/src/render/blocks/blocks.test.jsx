import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MessageContent } from '../MessageContent';
import { BLOCK_RENDERERS } from '.';
import { ChartBlock, ChartView } from './ChartBlock';
import { yScale } from './chartScale';
import { CompareBlock } from './CompareBlock';
import { StatsBlock } from './StatsBlock';
import { TimelineBlock } from './TimelineBlock';
import { CHART, COMPARE, STATS, TIMELINE } from '../__fixtures__/samples';

const F = '```';
const block = (container) => container.querySelector('section.ledger-block');
const renderBlock = (text) => {
  const utils = render(<MessageContent content={text} />);
  return { ...utils, sec: block(utils.container) };
};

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
    const lines = sec.querySelectorAll('polyline');
    expect(lines).toHaveLength(2);
    expect(lines[0].getAttribute('points').split(' ')).toHaveLength(6);
    expect(sec.querySelectorAll('[data-mark="point"]')).toHaveLength(12);
    // Second series is dashed so it doesn't depend on colour.
    expect(lines[0].style.strokeDasharray).toBe('none');
    expect(lines[1].style.strokeDasharray).toBe('6 4');
    expect(sec).toHaveTextContent('unit: ms');
    expect(within(sec).getByRole('img', { name: 'p95 latency by concurrent users' })).toBeInTheDocument();
  });

  it('draws grouped bars, one per value', () => {
    const { sec } = renderBlock(BAR);
    expect(sec.querySelectorAll('[data-mark="bar"]')).toHaveLength(6);
    expect(sec).toHaveTextContent('keyword');
    expect(sec).toHaveTextContent('vector');
  });

  it('draws a filled area under each line', () => {
    const { sec } = renderBlock(AREA);
    expect(sec.querySelectorAll('polygon')).toHaveLength(1);
    expect(sec.querySelectorAll('polyline')).toHaveLength(1);
  });

  it('draws a pie with one slice per row and percentages', () => {
    const { sec } = renderBlock(PIE);
    expect(sec.querySelectorAll('[data-mark="slice"]')).toHaveLength(3);
    expect(within(sec).getByTestId('block-status')).toHaveTextContent('3 slices');
    expect(sec).toHaveTextContent('embeddings');
    expect(sec).toHaveTextContent('610 · 59%');
  });

  it('toggles between chart and table', async () => {
    const user = userEvent.setup();
    const { sec } = renderBlock(CHART);
    await user.click(within(sec).getByRole('button', { name: 'Table' }));
    expect(sec.querySelector('svg')).toBeNull();
    const table = within(sec).getByRole('table');
    expect(within(table).getAllByRole('row')).toHaveLength(7);
    await user.click(within(sec).getByRole('button', { name: 'Chart' }));
    expect(sec.querySelectorAll('polyline')).toHaveLength(2);
  });

  it('thins out x labels when the column is narrow', () => {
    const many = `${F}chart bar\nmonth, sales\n${Array.from({ length: 12 }, (_, i) => `M${i + 1}, ${i + 3}`).join('\n')}\n${F}`;
    const wide = renderBlock(many);
    expect(wide.sec.querySelectorAll('[data-xlabel]').length).toBe(12);
    wide.unmount();

    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        disconnect() {}
      }
    );
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({ width: 360 });
    const narrow = renderBlock(many);
    const shown = narrow.sec.querySelectorAll('[data-xlabel]').length;
    expect(shown).toBeGreaterThan(1);
    expect(shown).toBeLessThan(12);
    expect(narrow.sec.querySelector('svg')).toHaveAttribute('width', '360');
  });

  it('handles negative values and empty charts', () => {
    expect(yScale([-30, 50]).ticks).toContain(0);
    expect(yScale([-30, 50]).lo).toBeLessThanOrEqual(-30);
    expect(yScale([3, 512]).hi).toBe(600);
    expect(yScale([41]).ticks).toEqual([0, 10, 20, 30, 40, 50]);
    expect(yScale([2100]).ticks).toEqual([0, 500, 1000, 1500, 2000, 2500]);
    expect(yScale([-7, -2]).ticks).toEqual([-8, -6, -4, -2, 0]);
    expect(yScale([]).ticks).toEqual([0, 0.2, 0.4, 0.6, 0.8, 1]);
    const { container } = render(
      <ChartView model={{ type: 'bar', columns: ['x', 'v'], rows: [['a', -5], ['b', 7]] }} />
    );
    expect(container.querySelectorAll('[data-mark="bar"]')).toHaveLength(2);
  });

  it('shows a placeholder while streaming with no rows', () => {
    const { container } = render(<MessageContent content={`${F}chart line\ntitle: Pending\nusers, p95\n`} isStreaming />);
    expect(block(container)).toHaveTextContent('Waiting for rows…');
  });
});

describe('CompareBlock', () => {
  it('marks the pick row and shows the note', () => {
    const { sec } = renderBlock(COMPARE);
    expect(within(sec).getByTestId('block-status')).toHaveTextContent('3 options');
    const picked = sec.querySelectorAll('tr[data-pick="true"]');
    expect(picked).toHaveLength(1);
    expect(picked[0]).toHaveTextContent('Postgres');
    expect(picked[0]).toHaveTextContent('Pick');
    expect(picked[0].className).toContain('bg-pick-tint');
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
    expect(sec.querySelector('tr[data-pick="true"]')).toHaveTextContent('Postgres');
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
  it('renders each figure with label, value, note and a colour square', () => {
    const { sec } = renderBlock(STATS);
    expect(within(sec).getByTestId('block-status')).toHaveTextContent('4 figures');
    const stats = sec.querySelectorAll('[data-stat]');
    expect(stats).toHaveLength(4);
    expect(stats[1]).toHaveTextContent('Peak throughput');
    expect(stats[1]).toHaveTextContent('1,940 q/s');
    expect(stats[1]).toHaveTextContent('HNSW index');
    expect(stats[1].querySelector('.stat-mark').style.background).toBe('var(--c2)');
    expect(sec.querySelector('dl').className).toContain('@[520px]:grid-cols-4');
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
});
