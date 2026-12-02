import { describe, expect, it } from 'vitest';
import { sanitizeSvg } from './svgSafe';

const clean = (s) => sanitizeSvg(s, 'p');

describe('sanitizeSvg', () => {
  it('keeps shapes and adds a viewBox from width/height', () => {
    const out = clean('<svg width="100" height="50"><rect x="1" y="1" width="10" height="10" fill="var(--c1)"/></svg>');
    expect(out.width).toBe(100);
    expect(out.height).toBe(50);
    expect(out.svg).toContain('viewBox="0 0 100 50"');
    expect(out.svg).toContain('fill="var(--c1)"');
    expect(out.svg).not.toMatch(/\swidth="100"/);
  });

  it('removes scripts, handlers, foreignObject, images and outside links', () => {
    const out = clean(`<svg viewBox="0 0 10 10" onload="alert(1)">
      <script>alert(1)</script>
      <foreignObject><div>x</div></foreignObject>
      <image href="https://evil.example/a.png"/>
      <a href="javascript:alert(1)"><text>t</text></a>
      <rect onclick="alert(1)" fill="url(https://evil.example/x)" width="1" height="1"/>
      <use href="https://evil.example/s.svg#a"/>
    </svg>`).svg;
    for (const bad of ['script', 'alert', 'foreignObject', '<image', 'evil.example', 'javascript', '<a ']) {
      expect(out).not.toContain(bad);
    }
  });

  it('prefixes ids and their references', () => {
    const out = clean(`<svg viewBox="0 0 10 10"><defs><linearGradient id="g"><stop offset="0"/></linearGradient>
      <path id="dot" d="M0 0"/></defs><rect fill="url(#g)" width="1" height="1"/><use href="#dot"/></svg>`).svg;
    expect(out).toContain('id="p-g"');
    expect(out).toContain('url(#p-g)');
    expect(out).toContain('href="#p-dot"');
  });

  it('scopes <style> rules to the drawing and drops @-rules', () => {
    const out = clean(`<svg viewBox="0 0 10 10"><style>@import url(https://evil.example/x.css);
      text { fill: red } .a, svg .b { stroke: blue } @media (min-width: 1px) { rect { fill: red } }
      .c { background: url(https://evil.example/y.png) }</style><text class="a">x</text></svg>`).svg;
    expect(out).toContain('#p-root text{ fill: red }');
    expect(out).toContain('#p-root .a, #p-root .b{ stroke: blue }');
    expect(out).not.toContain('@import');
    expect(out).not.toContain('@media');
    expect(out).not.toContain('evil.example');
  });

  it('returns null without an svg element', () => {
    expect(clean('<div>hi</div>')).toBeNull();
    expect(clean('')).toBeNull();
  });
});
