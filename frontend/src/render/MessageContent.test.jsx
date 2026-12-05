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

  it('shows inline view switch, overflow menu, and expand controls without hover gating', async () => {
    const user = userEvent.setup();
    const { container } = render(<MessageContent content={CHART} />);
    const sec = blocks(container)[0];

    const actions = within(sec).getByTestId('block-actions');
    expect(actions.className).not.toContain('opacity-0');
    expect(within(sec).queryByRole('button', { name: 'Show actions' })).toBeNull();
    expect(
      within(actions)
        .getAllByRole('button')
        .map((b) => b.getAttribute('aria-label') || b.textContent.trim())
    ).toEqual(['Chart', 'Table', 'More actions', 'Expand']);

    await user.click(within(actions).getByRole('button', { name: 'More actions' }));
    const menu = within(actions).getByRole('menu', { name: 'More actions' });
    expect(within(menu).getAllByRole('menuitem').map((m) => m.textContent.trim())).toEqual([
      'Download CSV',
      'Download SVG',
      'Download PNG'
    ]);

    await user.keyboard('{Escape}');
    expect(within(actions).queryByRole('menu')).toBeNull();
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

  it('EXPAND opens a dialog; no SOURCE or COPY', async () => {
    const user = userEvent.setup();

    const { container } = render(<MessageContent content={CHART} />);
    const sec = blocks(container)[0];

    expect(within(sec).queryByRole('button', { name: 'Source' })).toBeNull();
    expect(within(sec).queryByRole('button', { name: 'Copy' })).toBeNull();
    expect(within(sec).queryByTestId('block-source')).toBeNull();

    sec.closest('dialog').showModal = function () { this.open = true; };
    await user.click(within(sec).getByRole('button', { name: 'Expand' }));
    const dialog = await screen.findByRole('dialog');
    const expanded = within(dialog).getByTestId('block-actions');
    expect(within(expanded).getByRole('button', { name: 'More actions' })).toBeInTheDocument();
    expect(within(expanded).getByRole('button', { name: 'Close' })).toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: 'Expand' })).toBeNull();
    expect(within(dialog).getByRole('heading', { name: 'p95 latency by concurrent users' })).toBeInTheDocument();
  });

  it('offers EXPAND only on charts and wide compare tables', () => {
    const hasExpand = (content) => {
      const { container, unmount } = render(<MessageContent content={content} />);
      const found = Boolean(within(blocks(container)[0]).queryByRole('button', { name: 'Expand' }));
      unmount();
      return found;
    };
    expect(hasExpand(CHART)).toBe(true);
    expect(hasExpand(COMPARE)).toBe(true);
    expect(hasExpand(`${F}compare\ncriteria: A, B\nX | 1 | 2\nY | 3 | 4\n${F}`)).toBe(false);
    for (const content of [STATS, TIMELINE, CHOICES, FORM]) expect(hasExpand(content)).toBe(false);
  });

  it('falls back to source view when a finished block parses to zero items', () => {
    const malformed = `${F}choices\nquestion: Pick one\nOption A without bullet\nOption B without bullet\n${F}`;
    const { container } = render(<MessageContent content={malformed} />);
    const sec = blocks(container)[0];
    expect(sec).toHaveAttribute('data-kind', 'choices');
    expect(within(sec).getByTestId('block-status')).toHaveTextContent('error');
    expect(within(sec).getByTestId('block-source')).toHaveTextContent('Option A without bullet');
  });

  it('wraps single overflow actions in the More actions menu and omits it when empty', async () => {
    const user = userEvent.setup();
    const { container, unmount } = render(<MessageContent content={COMPARE} />);
    const sec = blocks(container)[0];
    expect(within(sec).getByRole('button', { name: 'Expand' })).toBeInTheDocument();
    const more = within(sec).getByRole('button', { name: 'More actions' });
    await user.click(more);
    const menu = within(sec).getByRole('menu', { name: 'More actions' });
    expect(within(menu).getAllByRole('menuitem').map((m) => m.textContent.trim())).toEqual([
      'Download CSV'
    ]);
    unmount();

    const statsView = render(<MessageContent content={STATS} />);
    expect(within(blocks(statsView.container)[0]).queryByRole('button', { name: 'More actions' })).toBeNull();
    statsView.unmount();

    const uiView = render(<MessageContent content={`${F}ui\ntext hello\n${F}`} />);
    const uiSec = blocks(uiView.container)[0];
    expect(within(uiSec).getByRole('button', { name: 'Expand' })).toBeInTheDocument();
    expect(within(uiSec).queryByRole('button', { name: 'More actions' })).toBeNull();
  });
});
