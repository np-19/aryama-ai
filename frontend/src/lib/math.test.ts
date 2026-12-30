import { describe, expect, it } from 'vitest';
import { hasMath, prepareMath } from './math';

describe('math detection and preparation', () => {
  it('detects and rewrites single-digit inline LaTeX consistently', () => {
    expect(hasMath('Positive $5$ in binary is `00000101`.')).toBe(true);
    expect(prepareMath('Positive $5$ in binary is `00000101`.')).toBe('Positive $$5$$ in binary is `00000101`.');

    expect(hasMath('Add $1$: `11111010 + 1 = 11111011`.')).toBe(true);
    expect(prepareMath('Add $1$: `11111010 + 1 = 11111011`.')).toBe('Add $$1$$: `11111010 + 1 = 11111011`.');

    expect(hasMath('Result is ($4$).')).toBe(true);
    expect(prepareMath('Result is ($4$).')).toBe('Result is ($$4$$).');
  });

  it('detects and rewrites multi-char, \\(...\\), \\[...\\], and $$...$$ math', () => {
    expect(hasMath('Inline $x + 1$ formula')).toBe(true);
    expect(prepareMath('Inline $x + 1$ formula')).toBe('Inline $$x + 1$$ formula');

    expect(hasMath('Paren \\(a^2 + b^2\\)')).toBe(true);
    expect(prepareMath('Paren \\(a^2 + b^2\\)')).toBe('Paren $$a^2 + b^2$$');

    expect(hasMath('Display \\[E = mc^2\\]')).toBe(true);
    expect(prepareMath('Display \\[E = mc^2\\]')).toBe('Display \n$$\nE = mc^2\n$$\n');
  });

  it('does not treat currency values as math', () => {
    expect(hasMath('This costs $5 and $10 total.')).toBe(false);
    expect(prepareMath('This costs $5 and $10 total.')).toBe('This costs $5 and $10 total.');

    expect(hasMath('Prices: $5,$10')).toBe(false);
    expect(prepareMath('Prices: $5,$10')).toBe('Prices: $5,$10');

    expect(hasMath('Only $5')).toBe(false);
  });

  it('leaves code spans and fenced code blocks untouched in prepareMath', () => {
    expect(prepareMath('Use `$1$` in shell and $1$ in math.')).toBe('Use `$1$` in shell and $$1$$ in math.');
    expect(prepareMath('```sh\necho $1$\n```')).toBe('```sh\necho $1$\n```');
  });
});
