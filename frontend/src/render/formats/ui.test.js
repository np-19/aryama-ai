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
    expect(types(n)).toEqual(['heading', 'section', 'item', 'divider', 'callout']);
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
