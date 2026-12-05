import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MessageContent } from './MessageContent';
import { BLOCK_RENDERERS } from './blocks';
import { CHART, CHOICES, COMPARE, FORM, STATS, TIMELINE } from './__fixtures__/samples';

const F = '```';
const blocks = (container) => container.querySelectorAll('section.ledger-block');

describe('MessageContent', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('splits markdown and blocks in order', () => {
    const text = `Intro paragraph.\n\n${CHART}\n\nBetween.\n\n${STATS}\n\nOutro.`;
    const { container } = render(<MessageContent content={text} />);

    const secs = blocks(container);
    expect(secs).toHaveLength(2);
    expect(secs[0]).toHaveAttribute('data-kind', 'chart');
    expect(secs[1]).toHaveAttribute('data-kind', 'stats');
    expect(within(secs[0]).getByText('p95 latency by concurrent users')).toBeInTheDocument();
    expect(within(secs[1]).getByText('Peak throughput')).toBeInTheDocument();

    const mds = container.querySelectorAll('.md');
    expect(mds).toHaveLength(3);
    expect(mds[0]).toHaveTextContent('Intro paragraph.');
    expect(mds[1]).toHaveTextContent('Between.');
    expect(mds[2]).toHaveTextContent('Outro.');
    // No fence text leaks into markdown.
    expect(container.textContent).not.toContain(F);
  });

  it('sends an unknown fence language to the code block', async () => {
    const text = `Code:\n\n${F}python\nprint("hi")\n${F}\n`;
    const { container } = render(<MessageContent content={text} />);

    expect(blocks(container)).toHaveLength(0);
    // CodeBlock is lazy; its first import can take over 1s when the worker pool is busy.
    expect(await screen.findByText('python', {}, { timeout: 5000 })).toBeInTheDocument();
    expect(container.textContent).toContain('print("hi")');
  });

  it('shows the source view when a block fails to render', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const original = BLOCK_RENDERERS.chart;
    BLOCK_RENDERERS.chart = () => {
      throw new Error('boom');
    };
    try {
      const { container } = render(<MessageContent content={CHART} />);
      const sec = blocks(container)[0];
      expect(sec).toHaveAttribute('data-kind', 'chart');
      expect(within(sec).getByText(/Could not render this block/)).toBeInTheDocument();
      expect(within(sec).getByTestId('block-source')).toHaveTextContent('users, keyword, vector');
      expect(within(sec).getByTestId('block-status')).toHaveTextContent('error');
    } finally {
      BLOCK_RENDERERS.chart = original;
    }
  });

  it('keeps only the Chart / Table switch beside the caption', async () => {
    const user = userEvent.setup();
    const { container } = render(<MessageContent content={CHART} />);
    const sec = blocks(container)[0];
    const actions = within(sec).getByTestId('block-actions');
    expect(sec).toHaveAttribute('data-surface', 'inline');
    expect(sec.firstElementChild).toHaveClass('ledger-content');
    expect(sec.lastElementChild).toHaveClass('ledger-caption');
    expect(sec.lastElementChild).toContainElement(actions);
    expect(within(actions).getAllByRole('button').map((b) => b.textContent.trim())).toEqual(['Chart', 'Table']);
    await user.click(within(actions).getByRole('button', { name: 'Table' }));
    expect(within(sec).getByRole('table')).toBeVisible();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('uses dividers for interactive replies and keeps diffs framed', () => {
    const diff = `${F}diff\n-old\n+new\n${F}`;
    const { container } = render(<MessageContent content={`${FORM}\n\n${CHOICES}\n\n${diff}`} />);
    expect([...blocks(container)].map((block) => block.dataset.surface)).toEqual(['divided', 'divided', 'framed']);
  });

  it('marks a block that is still arriving as streaming, without actions', () => {
    const partial = `Here:\n\n${F}chart line\ntitle: Latency\nunit: ms\nusers, p95\n25, 3`;
    const { container } = render(<MessageContent content={partial} isStreaming />);
    const sec = blocks(container)[0];

    expect(within(sec).getByTestId('block-status')).toHaveTextContent('streaming');
    expect(within(sec).queryByTestId('block-actions')).toBeNull();
    // The partial last row ("25, 3") is ignored, so there are no rows yet.
    expect(within(sec).getByText('Waiting for rows…')).toBeInTheDocument();
  });

  it('reads every line of an unclosed block once the reply has finished', () => {
    const cut = `${F}chart line\ntitle: Latency\nusers, p95\n25, 34`;
    const { container } = render(<MessageContent content={cut} />);
    const sec = blocks(container)[0];

    // Not streaming, and the last row ("25, 34") is read.
    expect(within(sec).getByTestId('block-status')).toHaveTextContent('1 point · 1 series');
  });

  it('does not re-render a finished block while later tokens stream in', () => {
    const original = BLOCK_RENDERERS.stats;
    const renders = vi.fn();
    BLOCK_RENDERERS.stats = (props) => {
      renders();
      return original(props);
    };
    try {
      const { rerender } = render(<MessageContent content={`${STATS}\n\nAfter`} isStreaming />);
      expect(renders).toHaveBeenCalledTimes(1);
      rerender(<MessageContent content={`${STATS}\n\nAfter the block`} isStreaming />);
      rerender(<MessageContent content={`${STATS}\n\nAfter the block, more`} isStreaming />);
      expect(renders).toHaveBeenCalledTimes(1);
      expect(screen.getByText('After the block, more')).toBeInTheDocument();
    } finally {
      BLOCK_RENDERERS.stats = original;
    }
  });

  it('formats incomplete Markdown at the live tail and preserves rich blocks and shared link definitions', async () => {
    const text = `Read [docs][guide].\n\n${STATS}\n\n[guide]: https://example.com/guide\n\n**Current result`;
    const { rerender } = render(<MessageContent content={text} isStreaming showCaret />);
    const result = await screen.findByText('Current result', { selector: 'strong' });
    expect(result).toBeVisible();
    expect(screen.getByText('Peak throughput')).toBeVisible();
    expect(screen.getByRole('link', { name: 'docs' })).toHaveAttribute('href', 'https://example.com/guide');
    rerender(<MessageContent content={`${text}**`} />);
    expect(screen.getByText('Current result', { selector: 'strong' })).toBeVisible();
  });

  it('keeps raw HTML and unsafe links inactive while formatting the live tail', async () => {
    render(<MessageContent isStreaming content={'[unsafe](javascript:alert%281%29) <img src="https://example.com/raw.png">\n\n**Live'} />);
    expect(await screen.findByText('Live', { selector: 'strong' })).toBeVisible();
    expect(screen.queryByRole('link', { name: 'unsafe' })).toBeNull();
    expect(screen.queryByRole('img')).toBeNull();
  });

  it('falls back to source view when a finished block parses to zero items', () => {
    const malformed = `${F}choices\nquestion: Pick one\nOption A without bullet\nOption B without bullet\n${F}`;
    const { container } = render(<MessageContent content={malformed} />);
    const sec = blocks(container)[0];
    expect(sec).toHaveAttribute('data-kind', 'choices');
    expect(within(sec).getByTestId('block-status')).toHaveTextContent('error');
    expect(within(sec).getByTestId('block-source')).toHaveTextContent('Option A without bullet');
  });

  it('renders comparisons and UI widgets without download or expand controls', () => {
    const widget = `${F}ui\ntext hello\n${F}`;
    const { container } = render(<MessageContent content={`${COMPARE}\n\n${widget}`} />);
    for (const block of blocks(container)) {
      expect(within(block).queryByTestId('block-actions')).toBeNull();
    }
  });
});
