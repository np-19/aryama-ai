import { describe, expect, it } from 'vitest';
import { splitFences } from './parseFences';
import { REPLY } from './__fixtures__/samples';

const F = '```';

describe('splitFences', () => {
  it('splits markdown and blocks in order', () => {
    const segs = splitFences(REPLY);
    expect(segs.map((s) => s.t === 'md' ? 'md' : s.lang)).toEqual(['md', 'compare', 'md', 'choices']);
    expect(segs[1].closed).toBe(true);
    expect(segs[1].lines[0]).toBe('title: Database for a notes app with semantic search');
    expect(segs[0].text).toContain('Postgres with pgvector');
  });

  it('reads the language and argument from the opener', () => {
    const [seg] = splitFences(`${F}Chart  line extra\n1\n${F}`);
    expect(seg).toMatchObject({ lang: 'chart', arg: 'line extra', lines: ['1'], closed: true });
  });

  it('splits ordinary code fences too, including ones with no language', () => {
    const segs = splitFences(`a\n${F}python\nprint(1)\n${F}\n${F}\nplain\n${F}`);
    expect(segs.filter((s) => s.t === 'block').map((s) => s.lang)).toEqual(['python', '']);
  });

  it('marks an unclosed fence as not closed', () => {
    const segs = splitFences(`Intro\n\n${F}stats\ntitle: x\nA: 1`);
    expect(segs.at(-1)).toMatchObject({ t: 'block', lang: 'stats', closed: false, lines: ['title: x', 'A: 1'] });
  });

  it('holds back a trailing partial fence opener', () => {
    for (const tail of ['`', '``', F, `${F}cha`, `${F}chart`, '~~']) {
      const segs = splitFences(`Some text\n${tail}`);
      expect(segs).toEqual([{ t: 'md', text: 'Some text' }]);
    }
    // ...but not inline code at the end of a sentence.
    expect(splitFences('use `x`')).toEqual([{ t: 'md', text: 'use `x`' }]);
    // A full opener line followed by a newline is a block.
    expect(splitFences(`${F}chart\n`).at(-1)).toMatchObject({ t: 'block', lang: 'chart', closed: false });
  });

  it('needs a closing fence of the same character, at least as long', () => {
    const segs = splitFences(`${'````'}md\n${F}chart\nx\n${F}\n${'````'}`);
    expect(segs).toHaveLength(1);
    expect(segs[0]).toMatchObject({ lang: 'md', closed: true, lines: [`${F}chart`, 'x', F] });
    const tilde = splitFences(`~~~chart\n${F}\n~~~`);
    expect(tilde[0]).toMatchObject({ lang: 'chart', lines: [F], closed: true });
  });

  it('does not treat inline triple backticks as a fence', () => {
    expect(splitFences(`${F}x${F} inline`)).toEqual([{ t: 'md', text: `${F}x${F} inline` }]);
  });

  it('removes the opener indent from block lines', () => {
    const [, seg] = splitFences(`1. Step\n   ${F}bash\n   ls -la\n   ${F}`);
    expect(seg).toMatchObject({ lang: 'bash', lines: ['ls -la'], closed: true });
  });

  it('handles Windows line endings', () => {
    const segs = splitFences(REPLY.replace(/\n/g, '\r\n'));
    expect(segs.map((s) => s.t === 'md' ? 'md' : s.lang)).toEqual(['md', 'compare', 'md', 'choices']);
    expect(segs[1].lines.every((l) => !l.includes('\r'))).toBe(true);
    expect(segs[1].closed).toBe(true);
  });

  it('never throws on odd input', () => {
    for (const v of [undefined, null, '', '\n\n', F, `${F}\n${F}\n${F}`, 42]) {
      expect(() => splitFences(v)).not.toThrow();
    }
  });
});
