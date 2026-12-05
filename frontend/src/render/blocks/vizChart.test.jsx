import { fireEvent, render, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { parseBlock } from '../formats';
import { ChartBlock } from './ChartBlock';

const block = (type, text) => parseBlock({ t: 'block', lang: 'chart', arg: type, lines: text.trim().split('\n'), closed: true });

async function renderChart(type, text) {
  const model = block(type, text);
  const view = render(<ChartBlock model={model} source={text} streaming={false} />);
  const sec = view.container.querySelector('section') || view.container;
  await within(sec).findByRole('img');
  return { ...view, sec, svg: within(sec).getByRole('img') };
}

const SCATTER = `title: Price vs rating
trend: on
product, price, rating, segment
A, 24, 3.9, budget
B, 31, 4.2, budget
C, 45, 4.4, mid
D, 68, 4.6, premium`;

const COMBO = `title: Revenue and margin
unit: k
bars: revenue
right: margin
right_unit: %
band: 20..30 Target
quarter, revenue, margin
Q1, 410, 18
Q2, 455, n/a
Q3, 520, 26`;

const WATERFALL = `title: Bridge
item, change
Revenue, 1200
Costs, -480
Gross, =
Other, 25
Net, =`;

const FUNNEL = `title: Signups
stage, users
Visit, 1000
Signup, 250
Paid, 40`;

describe('toolkit charts in ChartBlock', () => {
  it('draws a scatter with groups, a trend line and a readout', async () => {
    const { sec, svg } = await renderChart('scatter', SCATTER);
    expect(within(sec).getByText('4 points')).toBeInTheDocument();
    expect(svg.querySelectorAll('[data-mark="point"]')).toHaveLength(4);
    expect(svg.querySelector('[data-mark="trend"]')).not.toBeNull();
    expect(within(sec).getByRole('list', { name: 'Chart series' })).toHaveTextContent('budgetmidpremiumtrend');
    fireEvent.keyDown(svg, { key: 'ArrowRight' });
    expect(within(sec).getByTestId('chart-readout')).toHaveTextContent('A · price 24 · rating 3.9 · segment budget');
    fireEvent.keyDown(svg, { key: 'Escape' });
    expect(within(sec).queryByTestId('chart-readout')).toBeNull();
  });

  it('draws a combo with bars, a broken line, a right axis and a band', async () => {
    const { sec, svg } = await renderChart('combo', COMBO);
    expect(svg.querySelectorAll('[data-mark="bar"]')).toHaveLength(3);
    expect(svg.querySelectorAll('[data-mark="line"]')).toHaveLength(2);
    expect(svg.querySelector('[data-mark="band"]')).not.toBeNull();
    expect(svg.querySelector('[data-axis="y2"]')).not.toBeNull();
    fireEvent.keyDown(svg, { key: 'End' });
    expect(within(sec).getByTestId('chart-readout')).toHaveTextContent('Q3 · revenue 520 k · margin 26 %');
    fireEvent.keyDown(svg, { key: 'ArrowLeft' });
    expect(within(sec).getByTestId('chart-readout')).toHaveTextContent('Q2 · revenue 455 k · margin Missing');
  });

  it('draws a waterfall with totals, connectors and signed labels', async () => {
    const { sec, svg } = await renderChart('waterfall', WATERFALL);
    expect(within(sec).getByText('5 steps')).toBeInTheDocument();
    expect([...svg.querySelectorAll('[data-step]')].map((g) => g.dataset.step)).toEqual(['total', 'down', 'total', 'up', 'total']);
    expect(svg.querySelectorAll('[data-mark="connector"]')).toHaveLength(4);
    expect([...svg.querySelectorAll('[data-value]')].map((t) => t.textContent)).toEqual(['1,200', '−480', '720', '+25', '745']);
    fireEvent.click(svg.querySelectorAll('[data-hit]')[1]);
    expect(within(sec).getByTestId('chart-readout')).toHaveTextContent('Costs · change −480 · running total 720');
  });

  it('draws a funnel with shares of the first stage', async () => {
    const { sec, svg } = await renderChart('funnel', FUNNEL);
    expect(within(sec).getByText('3 stages')).toBeInTheDocument();
    expect(svg.querySelectorAll('[data-mark="stage"]')).toHaveLength(3);
    expect([...svg.querySelectorAll('[data-value]')].map((t) => t.textContent)).toEqual(['1,000', '250 · 25%', '40 · 4%']);
    fireEvent.keyDown(svg, { key: 'End' });
    expect(within(sec).getByTestId('chart-readout')).toHaveTextContent('Paid · 40 · 4% of Visit · 16% of previous stage');
  });

  it('gives every chart a screen-reader summary and a table view', async () => {
    const user = userEvent.setup();
    const { sec } = await renderChart('funnel', FUNNEL);
    expect(within(sec).getByTestId('chart-summary')).toHaveTextContent('Funnel chart: Signups. Visit 1,000 (100%), Signup 250 (25%), Paid 40 (4%).');
    await user.click(within(sec).getByRole('button', { name: 'Table' }));
    expect(within(sec).getByRole('table')).toHaveTextContent('Signup');
  });

  it('shades a band on a Recharts line chart too', async () => {
    const { sec } = await renderChart('line', 'band: 20..30 Normal\nm, v\nJan, 18\nFeb, 25\nMar, 31');
    expect(sec.querySelector('.recharts-reference-area')).not.toBeNull();
    expect(within(sec).getByTestId('chart-summary')).toHaveTextContent('Shaded range 20 to 30 (Normal).');
  });
});
