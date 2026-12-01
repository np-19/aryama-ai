import { checkReply, hasContent, report, summarize } from './checkReplies';

const reply = (id, expect, text, extra = {}) => ({ model: 'm', id, expect, text, tools: [], usage: null, error: null, ms: 0, ...extra });

describe('render eval checker', () => {
  it('accepts a clean block and reports parser warnings, unclosed fences and empty blocks', () => {
    expect(checkReply(reply('a', 'chart', 'Text\n```chart bar\nname, v\nA, 1\nB, 2\n```\nMore')).blocks[0]).toMatchObject({ kind: 'chart', ok: true });
    const warn = checkReply(reply('b', 'chart', '```chart bar\nname, v\nA, 1,940\n```')).blocks[0];
    expect(warn.ok).toBe(false);
    expect(warn.problems.join()).toMatch(/unquoted thousands/);
    expect(checkReply(reply('c', 'choices', '```choices\nquestion: q\n- A\n- B\n')).blocks[0].problems).toContain('unclosed fence');
    expect(checkReply(reply('d', 'choices', '```choices\nquestion: q\n- A\n```')).blocks[0].problems).toContain('no content');
    expect(
      checkReply(reply('f', 'form', '```form\nDates: text = , required (e.g., Dec 15)\n```')).blocks[0]
    ).toMatchObject({ kind: 'form', ok: true });
  });

  it('ignores code fences, flags app-built fences, markdown tables next to blocks and $n$', () => {
    const r = checkReply(reply('e', 'none', '```python\nx = 1\n```\n```steps\nsearch\n```\n| a | b |\n|---|---|\n| 1 | 2 |\nIt is $42$.'));
    expect(r.blocks).toHaveLength(0);
    expect(r.appFences).toEqual(['steps']);
    expect(r.mdTable).toBe(false);
    expect(r.mathNumbers).toBe(1);
    expect(checkReply(reply('f', 'stats', '```stats\nA: 1\n```\n| a | b |\n|---|---|\n| 1 | 2 |')).mdTable).toBe(true);
  });

  it('summarizes success, unwanted blocks and errors per model', () => {
    const s = summarize([
      reply('c1', 'chart', '```chart line\nm, v\nJan, 1\nFeb, 2\n```', { tools: ['execute_python_code'], usage: { llm_calls: 2, output_tokens: 30 } }),
      reply('c2', 'chart', 'No chart here.'),
      reply('p1', 'none', '```stats\nA: 1\n```'),
      reply('p2', 'none', 'Hello.'),
      reply('x', 'form', '', { error: 'quota' }),
    ]);
    const m = s.models.m;
    expect(m.byKind.chart).toMatchObject({ prompts: 2, used: 1, success: 1, blocks: 1, clean: 1 });
    expect(m).toMatchObject({ unwanted: 1, plain: 2, errors: 1, pythonForChart: 1, calls: 2, outTokens: 30 });
    expect(s.failures.map((f) => f.id)).toEqual(['x']);
    const md = report(s);
    expect(md).toMatch(/\| m \| chart \| 1\/2 \| 1\/2 \(50%\)/);
    expect(md).toMatch(/1\/2 \(50%\)/);
  });

  it('knows when a parsed block has content', () => {
    expect(hasContent({ kind: 'form', fields: [{}] })).toBe(true);
    expect(hasContent({ kind: 'compare', rows: [[1]] })).toBe(false);
    expect(hasContent({ kind: 'steps' })).toBe(false);
  });
});
