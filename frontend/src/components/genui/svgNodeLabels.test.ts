import { describe, expect, it } from 'vitest';
import { fitSvgNodeLabels } from './svgNodeLabels';

function diagram(content: string) {
  const host = document.createElement('div');
  host.innerHTML = `<svg><rect x="10" y="10" width="200" height="80"/> ${content}</svg>`;
  const svg = host.querySelector('svg')!;
  for (const line of svg.querySelectorAll('text, tspan')) {
    // jsdom has no SVG layout engine. Model a 12-unit row with a 3-unit descent.
    Object.assign(line, {
      getComputedTextLength: () => line.textContent === 'Short' ? 35 : 245,
      getBBox: () => ({ y: Number(line.getAttribute('y')) - 9, height: 12 })
    });
  }
  return svg;
}

describe('SVG card layout', () => {
  it('keeps left-aligned rows above the border and fits long output lines', () => {
    const svg = diagram(`
      <text x="30" y="30">Short</text>
      <text x="30" y="84">├── build.ninja</text>
      <text x="30" y="94">└── rules.ninja</text>
    `);
    const [heading, first, last] = svg.querySelectorAll('text');
    expect(fitSvgNodeLabels(svg)).toBe(true);
    expect(heading.getAttribute('y')).toBe('30');
    expect(heading.hasAttribute('textLength')).toBe(false);
    expect(first.getAttribute('textLength')).toBe('170');
    expect(first.getAttribute('y')).toBe('70');
    expect(last.getAttribute('y')).toBe('83');
    expect(fitSvgNodeLabels(svg)).toBe(false);
  });

  it('separates colliding rows and respects right-aligned line origins', () => {
    const svg = diagram(`
      <text x="180" y="26" text-anchor="end">Long title</text>
      <text x="180" y="33" text-anchor="end"><tspan x="180">Long subtitle</tspan></text>
    `);
    expect(fitSvgNodeLabels(svg)).toBe(true);
    expect(svg.querySelector('text')?.getAttribute('textLength')).toBe('160');
    expect(svg.querySelector('tspan')?.getAttribute('textLength')).toBe('160');
    expect(svg.querySelectorAll('text')[1].getAttribute('y')).toBe('39');
  });

  it('leaves unrelated labels and independent columns in place', () => {
    const svg = diagram(`
      <text x="30" y="24">Short</text>
      <text x="120" y="25">Short</text>
      <text x="30" y="105">Edge annotation</text>
      <text x="30" y="40" transform="rotate(90)">Axis</text>
      <text x="30" y="65" textLength="110">Already fitted</text>
    `);
    const original = svg.outerHTML;
    expect(fitSvgNodeLabels(svg)).toBe(false);
    expect(svg.outerHTML).toBe(original);
  });
});
