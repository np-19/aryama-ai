import { describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { MessageContent } from '../MessageContent';
import { standaloneSvg } from '../exportImage';
import { parseMermaid, parseSvg } from '../formats/diagram';

vi.mock('mermaid', () => ({
  default: {
    initialize: vi.fn(),
    render: vi.fn(async (id, code) => {
      if (code.includes('broken')) throw new Error('Parse error on line 2:\nmore');
      return {
        svg: `<svg id="${id}" width="100%" xmlns="http://www.w3.org/2000/svg" style="max-width: 200px;" viewBox="0 0 200 100"><text>${code.split('\n')[0]}</text></svg>`
      };
    }),
  },
}));

const F = '```';
const status = (c) => c.querySelector('[data-testid="block-status"]')?.textContent;

describe('diagram parsers', () => {
  it('reads a mermaid title line and diagram type', () => {
    expect(parseMermaid(['title: Login', 'flowchart LR', '  A --> B'])).toMatchObject({
      title: 'Login',
      code: 'flowchart LR\n  A --> B',
      diagram: 'flowchart',
    });
    expect(parseMermaid(['sequenceDiagram', 'A->>B: hi']).diagram).toBe('sequence');
  });

  it('reads an svg title', () => {
    expect(parseSvg(['<svg><title>Boxes</title></svg>']).title).toBe('Boxes');
    expect(parseSvg(['nope']).warnings).toEqual(['no <svg> element']);
  });
});

describe('MermaidBlock', () => {
  it('draws the diagram once the fence is closed', async () => {
    const { container } = render(<MessageContent content={`${F}mermaid\ntitle: Flow\nflowchart LR\n  A --> B\n${F}`} />);
    expect(container.querySelector('[data-kind="diagram"]')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('diagram').innerHTML).toContain('flowchart LR'));
    expect(screen.getByRole('heading', { name: 'Flow' })).toBeInTheDocument();
    expect(status(container)).toBe('flowchart');
    expect(screen.queryByRole('button', { name: 'Expand' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'More actions' })).toBeNull();
  });

  it('waits while streaming', () => {
    const { container } = render(<MessageContent content={`${F}mermaid\nflowchart LR\n  A --> B`} isStreaming />);
    expect(status(container)).toBe('streaming');
    expect(screen.getByText(/Drawing when the diagram is complete/)).toBeInTheDocument();
  });

  it('shows the source with the error when Mermaid fails', async () => {
    render(<MessageContent content={`${F}mermaid\nbroken\n${F}`} />);
    await waitFor(() => expect(screen.getByTestId('block-source')).toHaveTextContent('Could not draw this diagram: Parse error on line 2:'));
  });

  it('produces valid XML without duplicate width attributes in standaloneSvg', () => {
    const raw = '<svg id="mermaid-1" width="100%" xmlns="http://www.w3.org/2000/svg" style="max-width: 400px;" viewBox="0 0 400 200"><rect width="10" height="10"/></svg>';
    const out = standaloneSvg(raw, { width: 400, height: 200 });
    const openTag = out.match(/^<svg[^>]*>/)[0];
    expect(openTag.match(/\bwidth=/g)).toHaveLength(1);
    expect(openTag.match(/\bheight=/g)).toHaveLength(1);
    expect(openTag).toContain('width="400"');
    expect(openTag).toContain('height="200"');
    expect(openTag).not.toContain('max-width');
  });
});

describe('SvgBlock', () => {
  it('draws a sanitized svg', async () => {
    const { container } = render(
      <MessageContent content={`${F}svg\n<svg viewBox="0 0 100 50"><title>Box</title><rect width="10" height="10" onclick="x()"/></svg>\n${F}`} />
    );
    const drawing = await screen.findByTestId('drawing');
    expect(container.querySelector('[data-kind="drawing"]')).toBeInTheDocument();
    expect(drawing.querySelector('rect')).toBeInTheDocument();
    expect(drawing.innerHTML).not.toContain('onclick');
    expect(screen.queryByRole('button', { name: 'Expand' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'More actions' })).toBeNull();
  });

  it('falls back to the source without an svg element', async () => {
    render(<MessageContent content={`${F}svg\n<div>nope</div>\n${F}`} />);
    expect(await screen.findByTestId('block-source')).toHaveTextContent('Could not parse this block');
  });
});

describe('math', () => {
  it('renders inline and display math with KaTeX', async () => {
    const { container } = render(<MessageContent content={'Area is $\\pi r^2$.\n\n$$\nE = mc^2\n$$'} />);
    await waitFor(() => expect(container.querySelectorAll('.katex').length).toBe(2));
    expect(container.querySelector('.katex-display')).toBeInTheDocument();
  });

  it('renders a math fence as a display equation', async () => {
    const { container } = render(<MessageContent content={`${F}math\n\\int_0^1 x\\,dx\n${F}`} />);
    await waitFor(() => expect(container.querySelector('.katex-display')).toBeInTheDocument());
  });

  it('keeps dollar amounts as text', () => {
    const { container } = render(<MessageContent content={'It costs $5 and $10.'} />);
    expect(container.textContent).toContain('It costs $5 and $10.');
    expect(container.querySelector('.katex')).toBeNull();
  });
});
