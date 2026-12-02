import { describe, expect, it } from 'vitest';
import { hasMath, prepareMath } from './math';

describe('prepareMath', () => {
  it.each([
    ['Area is $\\pi r^2$.', 'Area is $$\\pi r^2$$.'],
    ['Inline \\(a+b\\) here', 'Inline $$a+b$$ here'],
    ['Then \\[x = 1\\] done', 'Then \n$$\nx = 1\n$$\n done'],
    ['$x$ and $y$', '$$x$$ and $$y$$'],
    ['already $$e=mc^2$$', 'already $$e=mc^2$$'],
  ])('%s', (input, out) => {
    expect(prepareMath(input)).toBe(out);
  });

  it.each([
    'costs $5 and $10',
    'between $5, $10 and $20',
    'US$5 or 5$',
    'price $ 10 $',
    'escaped \\$x\\$',
  ])('leaves money and escapes alone: %s', (text) => {
    expect(prepareMath(text)).toBe(text);
    expect(hasMath(text)).toBe(false);
  });

  it('leaves code spans and fences alone', () => {
    const text = 'Use `$x$` or\n```sh\necho $HOME$x\n```\nthen $y$';
    expect(prepareMath(text)).toBe('Use `$x$` or\n```sh\necho $HOME$x\n```\nthen $$y$$');
  });

  it('detects math', () => {
    expect(hasMath('so $x$ is')).toBe(true);
    expect(hasMath('$$\na\n$$')).toBe(true);
    expect(hasMath('\\(a\\)')).toBe(true);
    expect(hasMath('plain text')).toBe(false);
  });
});
