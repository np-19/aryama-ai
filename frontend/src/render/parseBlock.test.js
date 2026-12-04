import { describe, expect, it } from 'vitest';
import { splitFences } from './parseFences';
import { BLOCK_PARSERS, parseBlock } from './formats';
import { cells, num } from './formats/common';
import { ALL, CHART, CHOICES, COMPARE, FORM, STATS, TIMELINE } from './__fixtures__/samples';

const F = '```';
const parse = (text, opts) => parseBlock(splitFences(text).find((s) => s.t === 'block'), opts);
const fence = (lang, body) => `${F}${lang}\n${body}\n${F}`;

describe('common helpers', () => {
  it('reads loose numbers', () => {
    expect(num('1,940')).toBe(1940);
    expect(num('$12')).toBe(12);
    expect(num('12%')).toBe(12);
    expect(num(' -3.5 ')).toBe(-3.5);
    expect(num('−4')).toBe(-4);
    expect(num('+7')).toBe(7);
    expect(num('118 ms')).toBeNull();
    expect(num('')).toBeNull();
    expect(num('n/a')).toBeNull();
  });

  it('keeps separators inside quotes', () => {
    expect(cells('"Paris, France", 3, "say ""hi"""', ',')).toEqual(['Paris, France', '3', 'say "hi"']);
  });
});

describe('happy paths', () => {
  it('chart', () => {
    const m = parse(CHART);
    expect(m).toMatchObject({ kind: 'chart', type: 'line', title: 'p95 latency by concurrent users', unit: 'ms', closed: true });
    expect(m.columns).toEqual(['users', 'keyword', 'vector']);
    expect(m.rows).toHaveLength(6);
    expect(m.rows[3]).toEqual(['200', 39, 118]);
    expect(m.warnings).toEqual([]);
  });

  it('chart defaults to bar and reads loose numbers', () => {
    const m = parse(fence('chart', 'index, q/s\nNone, "2,100"\nHNSW, $1940\nBad, n/a'));
    expect(m.type).toBe('bar');
    expect(m.rows).toEqual([['None', 2100], ['HNSW', 1940], ['Bad', null]]);
    expect(m.warnings).toEqual(['No numeric values for "Bad".']);
  });

  it('keeps missing values and warns about discarded entries in JSON charts', () => {
    const m = parse(fence('chart line', JSON.stringify({
      x: 'month', y: ['revenue'], data: [
        { month: 'Jan', revenue: 100 },
        { month: 'Feb', revenue: 'not available' },
        null,
        { month: 'Mar', revenue: 300 }
      ]
    })));
    expect(m.rows).toEqual([['Jan', 100], ['Feb', null], ['Mar', 300]]);
    expect(m.warnings).toEqual(['Skipped entries that were not data rows.', 'No numeric values for "Feb".']);
  });

  it('chart glues unquoted thousands separators back together', () => {
    const m = parse(fence('chart bar', 'Scope, All websites, Top 1,000,000\nUses HTTPS by default, 90.7, 94.1'));
    expect(m.columns).toEqual(['Scope', 'All websites', 'Top 1,000,000']);
    expect(m.rows).toEqual([['Uses HTTPS by default', 90.7, 94.1]]);
    const n = parse(fence('chart', 'city, people\nParis, 2,100,000\nAustin, 961855'));
    expect(n.rows).toEqual([['Paris', 2100000], ['Austin', 961855]]);
  });

  it('chart with an unknown type falls back to bar with a warning', () => {
    const m = parse(fence('chart radar', 'a, b\nx, 1'));
    expect(m.type).toBe('bar');
    expect(m.warnings[0]).toMatch(/radar/);
  });

  it('compare', () => {
    const m = parse(COMPARE);
    expect(m).toMatchObject({ kind: 'compare', title: 'Database for a notes app with semantic search', note: 'SQLite is fine for a single user.' });
    // A `pick:` line is read as a header and ignored: no row, no recommendation.
    expect(m).not.toHaveProperty('pickIndex');
    expect(m.rows.map((r) => r[0])).not.toContain('pick: Postgres');
    expect(m.criteria).toEqual(['Vector search', 'Hosting', 'Ops effort', 'Best for']);
    expect(m.rows).toHaveLength(3);
    expect(m.rows[2]).toEqual(['SQLite', 'sqlite-vec extension', 'One local file', 'Lowest', 'Single-user or offline apps']);
    expect(m.warnings).toEqual([]);
  });

  it('compare accepts markdown-table rows', () => {
    const m = parse(fence('compare', 'criteria: Speed\n| A | fast |\n|---|---|\n| B | slow |'));
    expect(m.rows).toEqual([['A', 'fast'], ['B', 'slow']]);
  });

  it('stats', () => {
    const m = parse(STATS);
    expect(m.title).toBe('loadtest.csv, 6 runs');
    expect(m.items).toEqual([
      { label: 'p95 at 200 users', value: '118 ms', note: 'vector search' },
      { label: 'Peak throughput', value: '1,940 q/s', note: 'HNSW index' },
      { label: 'Errors', value: '0', note: 'of 41,200 queries' },
      { label: 'Index build', value: '3 min 12 s', note: '200k vectors' },
    ]);
  });

  it('timeline groups consecutive rows with the same When', () => {
    const m = parse(TIMELINE);
    expect(m.groups.map((g) => [g.when, g.items.length])).toEqual([['Mon', 2], ['Tue', 2], ['Wed', 1], ['Thu', 2]]);
    expect(m.groups[1].items).toEqual([{ what: 'Copy notes and build embeddings', status: 'now' }, { what: 'Build the HNSW index', status: '' }]);
    expect(m.groups[0].items[0].status).toBe('done');
    expect(m.warnings).toEqual([]);
  });

  it('timeline maps status words and warns on unknown ones', () => {
    const m = parse(fence('timeline', 'Q1 | A | completed\nQ2 | B | in progress\nQ3 | C | maybe'));
    expect(m.groups.map((g) => g.items[0].status)).toEqual(['done', 'now', '']);
    expect(m.warnings).toHaveLength(1);
  });

  it('choices', () => {
    const m = parse(CHOICES);
    expect(m).toMatchObject({ kind: 'choices', question: 'Which one should I set up?', multi: false });
    expect(m.options).toEqual([
      { label: 'Postgres + pgvector', description: 'One database for notes and vectors' },
      { label: 'MongoDB Atlas', description: 'Managed, vector search built in' },
      { label: 'SQLite + sqlite-vec', description: 'Local file, no server' },
    ]);
  });

  it('choices multi from header or argument', () => {
    expect(parse(fence('choices', 'question: Q\nmulti: yes\n- A')).multi).toBe(true);
    expect(parse(fence('choices multi', 'question: Q\n- A')).multi).toBe(true);
    expect(parse(fence('choices', '- A\n- B')).options.map((o) => o.label)).toEqual(['A', 'B']);
  });

  it('form', () => {
    const m = parse(FORM);
    expect(m).toMatchObject({ title: 'Database settings', description: 'Used for the docker-compose service and the app config.', submit: 'Prepare config' });
    expect(m.fields).toEqual([
      { label: 'Database name', name: 'database_name', type: 'text', options: [], default: 'notes', required: true },
      { label: 'Postgres version', name: 'postgres_version', type: 'select', options: ['16', '17'], default: '17', required: false },
      { label: 'Embedding size', name: 'embedding_size', type: 'number', options: [], default: '768', required: true },
      { label: 'Index', name: 'index', type: 'radio', options: ['HNSW', 'IVFFlat'], default: 'HNSW', required: false },
      { label: 'Keep SQLite as backup', name: 'keep_sqlite_as_backup', type: 'checkbox', options: [], default: true, required: false },
      { label: 'Notes', name: 'notes', type: 'textarea', options: [], default: '', required: false },
    ]);
    expect(m.warnings).toEqual([]);
  });

  it('form: field named like a header, checkbox groups, aliases, duplicates, no submit', () => {
    const m = parse(fence('form', [
      'title: T',
      'Description: textarea, required',
      'Toppings: checkbox [Cheese, "Ham, smoked", Olives] = Cheese, Olives',
      'Email: email',
      'Size: select',
      'Email: text',
    ].join('\n')));
    expect(m.description).toBeUndefined();
    expect(m.submit).toBe('Submit');
    expect(m.fields.map((f) => [f.name, f.type])).toEqual([
      ['description', 'textarea'], ['toppings', 'checkbox'], ['email', 'text'], ['size', 'text'], ['email_2', 'text'],
    ]);
    expect(m.fields[0].required).toBe(true);
    expect(m.fields[1].options).toEqual(['Cheese', 'Ham, smoked', 'Olives']);
    expect(m.fields[1].default).toEqual(['Cheese', 'Olives']);
    expect(m.warnings.some((w) => /Size/.test(w))).toBe(true);
  });

  it('form: keeps commas inside parentheses and moves hints/examples to placeholder', () => {
    const m = parse(fence('form', [
      'title: Discovery',
      'Data kind: select [Structured (rows, cols), Unstructured (text, images, blobs)] = Structured (rows, cols), required',
      'Travel dates: text = , required (e.g., Dec 15–22, 2026)',
      'Top skills: textarea = e.g. Python, AWS, React, required',
    ].join('\n')));
    expect(m.warnings).toEqual([]);
    expect(m.fields[0].options).toEqual(['Structured (rows, cols)', 'Unstructured (text, images, blobs)']);
    expect(m.fields[0].default).toBe('Structured (rows, cols)');
    expect(m.fields[1]).toMatchObject({ default: '', required: true, placeholder: 'e.g., Dec 15–22, 2026' });
    expect(m.fields[2]).toMatchObject({ default: '', required: true, placeholder: 'e.g. Python, AWS, React' });

    const cmp = parse(fence('compare', 'criteria: Cost ($/mo, annual), Speed\nA | 10 | fast'));
    expect(cmp.criteria).toEqual(['Cost ($/mo, annual)', 'Speed']);
  });

  it('returns null for languages that are not blocks', () => {
    expect(parse(fence('python', 'print(1)'))).toBeNull();
    expect(parseBlock({ t: 'md', text: 'x' })).toBeNull();
    expect(parseBlock(undefined)).toBeNull();
  });
});

describe('JSON fallback', () => {
  it('chart', () => {
    const m = parse(fence('chart', JSON.stringify({ type: 'area', title: 'T', unit: 'ms', x: 'users', y: ['p95'], data: [{ users: 25, p95: 34 }, { users: 50, p95: '41' }] })));
    expect(m).toMatchObject({ type: 'area', title: 'T', unit: 'ms', columns: ['users', 'p95'], rows: [['25', 34], ['50', 41]] });
  });

  it('chart infers x and y from the data', () => {
    const m = parse(fence('chart pie', '{"data":[{"name":"A","share":60},{"name":"B","share":40}]}'));
    expect(m).toMatchObject({ type: 'pie', columns: ['name', 'share'], rows: [['A', 60], ['B', 40]] });
  });

  it('choices', () => {
    const m = parse(fence('choices', '{"question":"Pick one","multi":true,"options":["A",{"label":"B","description":"bee"},{}]}'));
    expect(m).toMatchObject({ question: 'Pick one', multi: true, options: [{ label: 'A' }, { label: 'B', description: 'bee' }] });
    expect(m.warnings).toHaveLength(1);
  });

  it('broken JSON gives an empty model, not garbage rows', () => {
    const m = parse(fence('chart', '{"type":"bar", "data": [ {"a": 1}'));
    expect(m.rows).toEqual([]);
    expect(m.columns).toEqual([]);
  });
});

describe('malformed input', () => {
  it('skips bad lines with warnings and keeps the good ones', () => {
    expect(parse(fence('compare', 'Just a sentence\nA | 1\n| \nB | 2')).rows).toEqual([['A', '1'], ['B', '2']]);
    const s = parse(fence('stats', 'No colon here\nA: 1\n: nothing\nB:'));
    expect(s.items).toEqual([{ label: 'A', value: '1', note: undefined }]);
    expect(s.warnings).toHaveLength(3);
    expect(parse(fence('timeline', 'Mon\nMon | Ship')).groups).toEqual([{ when: 'Mon', items: [{ what: 'Ship', status: '' }] }]);
    const c = parse(fence('choices', 'question: Q\nnot an option\n- A'));
    expect(c.options).toHaveLength(1);
    expect(c.warnings).toHaveLength(1);
    const f = parse(fence('form', 'Name: text\nAge: integerish\nnonsense'));
    expect(f.fields.map((x) => x.name)).toEqual(['name']);
    expect(f.warnings).toHaveLength(2);
  });

  it('ignores unknown header keys and accepts headers anywhere', () => {
    const m = parse(fence('chart bar', 'colour: red\nx, y\nA, 1\ntitle: Late title\nB, 2'));
    expect(m.title).toBe('Late title');
    expect(m.rows).toHaveLength(2);
  });

  it('strips list bullets small models add', () => {
    expect(parse(fence('stats', '- A: 1 | n')).items[0]).toEqual({ label: 'A', value: '1', note: 'n' });
    expect(parse(fence('timeline', '1. Mon | Ship | done')).groups[0].when).toBe('Mon');
  });

  it('labels with commas in quotes', () => {
    const m = parse(fence('chart', 'city, people\n"Paris, France", "2,100,000"\n"Austin, TX", 961855'));
    expect(m.rows).toEqual([['Paris, France', 2100000], ['Austin, TX', 961855]]);
    expect(m.warnings).toEqual([]);
  });

  it('Windows line endings', () => {
    for (const [lang, text] of Object.entries(ALL)) {
      const a = parse(text);
      const b = parse(text.replace(/\n/g, '\r\n'));
      expect(b, lang).toEqual(a);
    }
  });

  it('a parser never throws, whatever it gets', () => {
    const junk = [[], [''], ['{'], ['[1,2]'], ['null'], ['|||'], [':::'], ['- '], ['a: select []'], [undefined], ['x'.repeat(5000)]];
    for (const parser of Object.values(BLOCK_PARSERS)) {
      for (const lines of junk) {
        expect(() => parser(lines, '')).not.toThrow();
        expect(Array.isArray(parser(lines, '').warnings)).toBe(true);
      }
    }
  });
});

// The list each block grows while streaming, flattened so they can be compared.
const ITEMS = {
  chart: (m) => m.rows,
  compare: (m) => m.rows,
  stats: (m) => m.items,
  timeline: (m) => m.groups.flatMap((g) => g.items.map((i) => [g.when, i])),
  choices: (m) => m.options,
  form: (m) => m.fields,
};
const SCALARS = ['type', 'title', 'unit', 'subtitle', 'pick', 'note', 'question', 'description'];

describe('streaming', () => {
  for (const [lang, text] of Object.entries(ALL)) {
    it(`${lang}: every prefix parses and results only grow`, () => {
      const final = parse(text);
      let prev = 0;
      for (let i = 0; i <= text.length; i++) {
        const prefix = text.slice(0, i);
        let segs;
        expect(() => { segs = splitFences(prefix); }).not.toThrow();
        const seg = segs.find((s) => s.t === 'block');
        if (!seg) continue;
        let m;
        expect(() => { m = parseBlock(seg); }).not.toThrow();
        const items = ITEMS[lang](m);
        // Never fewer items than before, and every item is already final.
        expect(items.length).toBeGreaterThanOrEqual(prev);
        expect(items, `prefix ${i}`).toEqual(ITEMS[lang](final).slice(0, items.length));
        prev = items.length;
        for (const k of SCALARS) {
          if (m[k] !== undefined && k !== 'type') expect(m[k], `${k} at ${i}`).toBe(final[k]);
        }
        if (lang === 'chart' && m.columns.length) expect(m.columns).toEqual(final.columns);
      }
      expect(prev).toBe(ITEMS[lang](final).length);
    });
  }

  it('JSON fallback stays empty until the JSON is complete', () => {
    const text = fence('choices', '{"question":"Q",\n"options":["A","B"]\n}');
    for (let i = 0; i <= text.length; i++) {
      const seg = splitFences(text.slice(0, i)).find((s) => s.t === 'block');
      if (!seg) continue;
      const m = parseBlock(seg);
      expect(m.options.length === 0 || m.options.length === 2).toBe(true);
    }
  });

  it('an unclosed block in a finished reply can be read in full', () => {
    const seg = splitFences(`${F}stats\nA: 1\nB: 2`)[0];
    expect(parseBlock(seg).items).toHaveLength(1);
    expect(parseBlock(seg, { partial: false }).items).toHaveLength(2);
  });
});
