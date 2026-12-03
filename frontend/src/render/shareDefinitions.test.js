import { describe, expect, it } from 'vitest';
import { shareDefinitions } from './shareDefinitions';

describe('shareDefinitions', () => {
  it('leaves segments without definitions alone', () => {
    const texts = ['Hello', 'World [x]'];
    expect(shareDefinitions(texts)).toBe(texts);
  });

  it('gives a reference link definition to the other segments', () => {
    const [a, b] = shareDefinitions(['See [the docs][d].', 'More.\n\n[d]: https://example.com']);
    expect(a).toContain('[d]: https://example.com');
    expect(b).toBe('More.\n\n[d]: https://example.com');
  });

  it("keeps a segment's own definition for a label", () => {
    const [a] = shareDefinitions(['[d]: https://a.example\n\n[x][d]', '[d]: https://b.example']);
    expect(a).not.toContain('b.example');
  });

  it('moves a footnote definition to the segment that references it', () => {
    const [a, b] = shareDefinitions(['Fact[^1].', 'Later.\n\n[^1]: Source, 2024.\n    more of it']);
    expect(a).toContain('[^1]: Source, 2024.\n    more of it');
    expect(b).not.toContain('[^1]:');
    expect(b).toContain('Later.');
  });
});
