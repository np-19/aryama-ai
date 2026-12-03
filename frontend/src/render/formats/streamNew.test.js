import { describe, expect, it } from 'vitest';
import { splitFences } from '../parseFences';
import { parseBlock } from './index';

// Every new block is cut at every character, as streaming delivers it: parsing
// never throws, and what was shown never disappears as more text arrives.
const F = '```';
const SAMPLES = {
  diff: `${F}diff\ntitle: Fix\n--- a/x.js\n+++ b/x.js\n@@ -1,3 +1,3 @@\n keep\n-old\n+new\n${F}`,
  files: `${F}files\ntitle: API\n== package.json\n{}\n== src/index.js\nconsole.log(1)\n${F}`,
  ui: `${F}ui\ntitle: Calc\ngrid 2\n  card A | x | 1 USD -> reply: A\n    rating 4 | 5\nchecklist Pack\n  - [x] Passport\n  - [ ] Jacket\nboard\n  column To do\n    item Docs\nslider Bill: 0..200 = 100 | 1 | USD\noutput Total: Bill * 1.1 | usd\n${F}`
};

const size = (kind, m) =>
  kind === 'diff'
    ? (m.added || 0) + (m.removed || 0)
    : kind === 'files'
      ? m.files?.length || 0
      : JSON.stringify(m.nodes || []).length > 2
        ? (m.nodes || []).length
        : 0;

describe('new blocks while streaming', () => {
  it.each(Object.keys(SAMPLES))('%s parses at every cut', (kind) => {
    const text = SAMPLES[kind];
    let last = 0;
    for (let i = 1; i <= text.length; i++) {
      const seg = splitFences(text.slice(0, i)).find((s) => s.t === 'block');
      if (!seg || seg.lang !== kind) continue;
      const model = parseBlock(seg);
      expect(model.warnings.some((w) => w.startsWith('parser error'))).toBe(false);
      const n = size(kind, model);
      expect(n).toBeGreaterThanOrEqual(last);
      last = n;
    }
    expect(last).toBeGreaterThan(0);
  });
});
