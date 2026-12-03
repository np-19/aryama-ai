import { describe, expect, it } from 'vitest';
import { parseBlock } from './index';
import { countUiNodes, parseUi } from './ui';

const SAMPLE = `label: Itinerary
title: Kyoto, 3 days
grid 3
  metric Budget | 1200 USD | flights excluded
  metric Hotels | 2
tabs
  tab Day 1
    list
      item Fushimi Inari | early | done
      Gion | evening walk
  tab Day 2
    text Arashiyama, then the **monkey park** | with pipes
kv
  Best month: March
  Currency | JPY
chart bar | Spend | USD
  day, usd
  Mon, 20
  Tue, 40
callout Book hotels early | warn
Price: 12
input Days: number = 3, required
submit Plan it
row
  button Make it cheaper -> reply: Cut the budget to 800 USD
  link Map | https://maps.google.com
image http://x.com/a.png | cap`;

const parse = (text) => parseUi(text.split('\n'));
const types = (nodes) => nodes.map((n) => n.type);

describe('parseUi', () => {
  const m = parse(SAMPLE);

  it('reads headers and the top-level elements', () => {
    expect(m.title).toBe('Kyoto, 3 days');
    expect(m.label).toBe('Itinerary');
    expect(types(m.nodes)).toEqual([
      'grid', 'tabs', 'kv', 'chart', 'callout', 'pair', 'input', 'submit', 'row', 'text',
    ]);
    expect(m.interactive).toBe(true);
  });

  it('nests by indentation', () => {
    const [grid, tabs] = m.nodes;
    expect(grid.cols).toBe(3);
    expect(grid.children.map((c) => c.args)).toEqual([
      ['Budget', '1200 USD', 'flights excluded'],
      ['Hotels', '2'],
    ]);
    expect(types(tabs.children)).toEqual(['tab', 'tab']);
    const list = tabs.children[0].children[0];
    expect(list.type).toBe('list');
    expect(list.children.map((c) => [c.type, ...c.args])).toEqual([
      ['item', 'Fushimi Inari', 'early', 'done'],
      ['item', 'Gion', 'evening walk'],
    ]);
  });

  it('keeps pipes in prose and reads a trailing tone', () => {
    const text = m.nodes[1].children[1].children[0];
    expect(text.args).toEqual(['Arashiyama, then the **monkey park** | with pipes']);
    expect(m.nodes[4].args).toEqual(['Book hotels early', 'warn']);
  });

  it('reads raw rows in kv and chart', () => {
    expect(m.nodes[2].pairs).toEqual([['Best month', 'March'], ['Currency', 'JPY']]);
    const chart = m.nodes[3].chart;
    expect(chart.type).toBe('bar');
    expect(chart.title).toBe('Spend');
    expect(chart.unit).toBe('USD');
    expect(chart.rows).toEqual([['Mon', 20], ['Tue', 40]]);
  });

  it('reads inputs like form fields', () => {
    expect(m.fields).toEqual([
      { label: 'Days', name: 'days', type: 'number', options: [], default: '3', required: true },
    ]);
  });

  it('reads button replies and https links, drops http images', () => {
    const [button, link] = m.nodes[8].children;
    expect(button).toMatchObject({ type: 'button', args: ['Make it cheaper'], reply: 'Cut the budget to 800 USD' });
    expect(link).toMatchObject({ type: 'link', url: 'https://maps.google.com' });
    expect(m.nodes[9]).toMatchObject({ type: 'text', args: ['cap'] });
    expect(m.warnings).toEqual(['image "http://x.com/a.png" is not an https URL']);
  });

  it('a button with no reply sends its label', () => {
    expect(parse('button Yes').nodes[0].reply).toBe('Yes');
  });

  it('accepts aliases, colons after names, bullets and tabs', () => {
    const n = parse('heading: Plan\ncard Trip\n\tstat Cost | 3\n- first\n---\nwarning Book early').nodes;
    expect(types(n)).toEqual(['heading', 'card', 'item', 'divider', 'callout']);
    expect(n[0].args).toEqual(['Plan']);
    expect(n[1].children[0]).toMatchObject({ type: 'metric', args: ['Cost', '3'] });
    expect(n[4].args).toEqual(['Book early', 'warn']);
  });

  it('reads tables with a header row and markdown rules', () => {
    const t = parse('table\n  | Name | Age |\n  |---|---|\n  | Ann | 31 |').nodes[0];
    expect(t.columns).toEqual(['Name', 'Age']);
    expect(t.rows).toEqual([['Ann', '31']]);
  });

  it('dedent closes containers, deeper uneven indent still nests', () => {
    const n = parse('row\n   button A\n   button B\ntext after').nodes;
    expect(types(n)).toEqual(['row', 'text']);
    expect(n[0].children).toHaveLength(2);
  });

  it('title: inside an element is a heading, not a header', () => {
    const m2 = parse('section A\n  title: Inner');
    expect(m2.title).toBeUndefined();
    expect(m2.nodes[0].children[0].type).toBe('heading');
  });

  it('accepts JSON as a fallback', () => {
    const j = parse(JSON.stringify({
      title: 'T',
      children: [
        { type: 'grid', columns: 2, children: [{ type: 'metric', label: 'A', value: '1' }] },
        { type: 'button', label: 'Go', reply: 'go now' },
      ],
    }));
    expect(j.title).toBe('T');
    expect(j.nodes[0]).toMatchObject({ type: 'grid', cols: 2 });
    expect(j.nodes[0].children[0].args).toEqual(['A', '1']);
    expect(j.nodes[1].reply).toBe('go now');
  });

  it('never throws while streaming and only grows', () => {
    let last = 0;
    for (let i = 0; i <= SAMPLE.length; i++) {
      const model = parseBlock({ t: 'block', lang: 'ui', arg: '', lines: SAMPLE.slice(0, i).split('\n'), closed: false });
      const n = countUiNodes(model.nodes);
      expect(n).toBeGreaterThanOrEqual(last - 1); // a half-read raw row may turn into an element
      last = n;
    }
    expect(last).toBeGreaterThan(10);
  });

  it('caps the number of elements', () => {
    const big = parse(Array.from({ length: 700 }, (_, i) => `text ${i}`).join('\n'));
    expect(big.nodes).toHaveLength(600);
    expect(big.warnings[0]).toMatch(/more than 600/);
  });
});

describe('ui richer elements', () => {
  const lines = (s) => s.split('\n');

  it('reads cards with a pick reply, galleries and ratings', () => {
    const m = parseUi(lines(`grid 3
  card Hotel Kanra | Karasuma · 4 min to station | 210 USD -> reply: Book Hotel Kanra
    image https://example.com/kanra.jpg | Lobby
    rating 4.6 | 5 | 1,203 reviews
    tag quiet
gallery Rooms
  image https://example.com/a.jpg
  image https://example.com/b.jpg`));
    const card = m.nodes[0].children[0];
    expect(card.type).toBe('card');
    expect(card.reply).toBe('Book Hotel Kanra');
    expect(card.children.map((c) => c.type)).toEqual(['image', 'rating', 'tag']);
    expect(m.nodes[1].type).toBe('gallery');
    expect(m.interactive).toBe(true);
  });

  it('keeps Key: value pairs that look like new element names', () => {
    const m = parseUi(lines('Total: 1,200 USD\nRange: 5-10 km\nDone: 3 tasks'));
    expect(m.nodes.map((n) => n.type)).toEqual(['pair', 'pair', 'pair']);
  });

  it('reads task lines into checks with stable ids', () => {
    const m = parseUi(lines(`checklist Packing
  - [x] Passport
  - [ ] Rain jacket | it rains in March
  Adapter
- [ ] Loose task`));
    const list = m.nodes[0];
    expect(list.children.map((c) => [c.type, c.checked])).toEqual([
      ['check', true],
      ['check', false],
      ['check', false]
    ]);
    expect(new Set([...list.children, m.nodes[1]].map((c) => c.id)).size).toBe(4);
    expect(m.nodes[1].type).toBe('check');
    expect(m.interactive).toBe(false);
  });

  it('turns board children into columns of items', () => {
    const m = parseUi(lines(`board Launch
  column To do
    item Write docs | API reference
  column Doing
    item Fix login | | blocked
  section Done
    item Set up CI`));
    const board = m.nodes[0];
    expect(board.children.map((c) => [c.type, c.args[0], c.children.length])).toEqual([
      ['column', 'To do', 1],
      ['column', 'Doing', 1],
      ['column', 'Done', 1]
    ]);
    expect(board.children[1].children[0].id).toBeTruthy();
  });

  it('reads sliders and outputs into a calculator', () => {
    const m = parseUi(lines(`slider Loan: 50,000..500,000 = 200,000 | 5000 | USD
slider Rate: 1..12 = 6.5 | 0.1 | %
slider Years: 5-30 = 25
output Monthly payment: Loan * (Rate/1200) / (1 - (1 + Rate/1200)^(-Years*12)) | usd
output Bad: Loan * Nope`));
    const [loan, rate, years] = m.calc.sliders;
    expect(loan).toMatchObject({ name: 'loan', min: 50000, max: 500000, value: 200000, step: 5000, unit: 'USD' });
    expect(rate).toMatchObject({ min: 1, max: 12, value: 6.5, step: 0.1 });
    expect(years).toMatchObject({ min: 5, max: 30, value: 25 });
    expect(m.calc.outputs[0]).toMatchObject({ name: 'monthly_payment', format: 'usd' });
    expect(m.calc.outputs[0].ast).toBeTruthy();
    expect(m.warnings.some((w) => w.includes('unknown name "nope"'))).toBe(true);
  });
});

describe('ui calculator slips', () => {
  it('reads `calculator: slider …` as a slider', () => {
    const m = parseUi(['calculator: slider Amount: 1000..20000 = 5000 | 500 |', 'output Pay: Amount / 12 | currency']);
    expect(m.calc.sliders[0]).toMatchObject({ name: 'amount', min: 1000, max: 20000, value: 5000 });
    expect(m.warnings).toEqual([]);
  });
});
