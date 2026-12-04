import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { MessageContent } from '../MessageContent';
import { buildAppDocument } from '../appSandbox';
import { parseApp } from '../formats/app';

const F = '```';
const status = (c) => c.querySelector('[data-testid="block-status"]')?.textContent;
const APP = `${F}app\ntitle: Tip calculator\n<input id="b" value="40">\n<script>aryama.reply('hi')</script>\n${F}`;

const tokenOf = (frame) => frame.getAttribute('srcdoc').match(/var T="([^"]+)"/)[1];
const fromFrame = (frame, data) =>
  act(() => {
    window.dispatchEvent(new MessageEvent('message', { data, source: frame.contentWindow }));
  });

describe('parseApp', () => {
  it('reads a title line or the page <title>', () => {
    expect(parseApp(['title: Calc', '<p>x</p>'])).toMatchObject({ title: 'Calc', code: '<p>x</p>' });
    expect(parseApp(['<html><head><title>Game</title></head></html>']).title).toBe('Game');
  });
});

describe('buildAppDocument', () => {
  it('wraps a fragment with the CSP, theme and bridge before the code', () => {
    const doc = buildAppDocument('<p>hi</p><script>x()</script>', { token: 't1', vars: { '--ink': '#111' }, dark: true });
    expect(doc).toMatch(/^<!DOCTYPE html><html data-theme="dark"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy"/);
    expect(doc).toContain("connect-src 'none'");
    expect(doc).toContain('https://cdn.jsdelivr.net');
    expect(doc).toContain(':root{--ink:#111}');
    expect(doc.indexOf('var T="t1"')).toBeLessThan(doc.indexOf('<p>hi</p>'));
  });

  it('puts the head first inside a whole document', () => {
    const doc = buildAppDocument('<!DOCTYPE html><html lang="en"><head><title>G</title></head><body>b</body></html>', { token: 't' });
    expect(doc).toMatch(/<html lang="en" data-theme="light"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy"/);
    expect(doc).toContain('<title>G</title>');
  });
});

describe('AppBlock', () => {
  it('runs in a sandbox without same-origin access', () => {
    const { container } = render(<MessageContent content={APP} messageId="m1" blockMode="open" onBlockReply={vi.fn()} />);
    const frame = screen.getByTestId('app-frame');
    expect(frame).toHaveAttribute('sandbox', 'allow-scripts');
    expect(frame.getAttribute('srcdoc')).toContain('<input id="b" value="40">');
    expect(screen.getByRole('heading', { name: 'Tip calculator' })).toBeInTheDocument();
    expect(status(container)).toBe('sandboxed');
  });

  it('waits while streaming', () => {
    render(<MessageContent content={`${F}app\n<p>one</p>\n<p>tw`} isStreaming />);
    expect(screen.queryByTestId('app-frame')).toBeNull();
    expect(screen.getByText(/Runs when the code is complete/)).toBeInTheDocument();
  });

  it('keeps interrupted app code as source and runs it only after a complete fence arrives', () => {
    const partial = APP.slice(0, -F.length);
    const { rerender } = render(<MessageContent content={partial} isStreaming />);
    expect(screen.queryByTestId('app-frame')).toBeNull();
    rerender(<MessageContent content={partial} />);
    expect(screen.queryByTestId('app-frame')).toBeNull();
    expect(screen.getByTestId('block-source')).toHaveTextContent('Incomplete app code');
    expect(screen.getByTestId('block-source')).toHaveTextContent("aryama.reply('hi')");

    rerender(<MessageContent content={APP} isStreaming />);
    expect(screen.queryByTestId('app-frame')).toBeNull();
    rerender(<MessageContent content={APP} isInterrupted />);
    expect(screen.queryByTestId('app-frame')).toBeNull();
    expect(screen.getByTestId('block-source')).toHaveTextContent('Incomplete app code');
    rerender(<MessageContent content={`${APP}\n`} isStreaming />);
    expect(screen.getByTestId('app-frame')).toBeInTheDocument();
  });

  it('uses the same iframe and sandbox token when expanding and closing', () => {
    const { container } = render(<MessageContent content={APP} />);
    const dialog = container.querySelector('dialog');
    // jsdom does not implement the browser's modal dialog methods.
    dialog.showModal = vi.fn(() => { dialog.open = true; });
    dialog.close = vi.fn(() => { dialog.open = false; });
    const frame = screen.getByTestId('app-frame');
    const token = tokenOf(frame);

    fireEvent.click(screen.getByRole('button', { name: 'Expand' }));
    expect(screen.getByRole('dialog', { name: 'app: Tip calculator' })).toContainElement(frame);
    expect(dialog.showModal).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(dialog.close).toHaveBeenCalledOnce();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByTestId('app-frame')).toBe(frame);
    expect(tokenOf(frame)).toBe(token);
  });

  it('sends aryama.reply as the next turn, only with the right token and source', () => {
    const onBlockReply = vi.fn();
    render(<MessageContent content={APP} messageId="m1" blockMode="open" onBlockReply={onBlockReply} />);
    const frame = screen.getByTestId('app-frame');
    fromFrame(frame, { __aryama: 'wrong', type: 'reply', text: 'nope' });
    act(() => {
      window.dispatchEvent(new MessageEvent('message', { data: { __aryama: tokenOf(frame), type: 'reply', text: 'nope' }, source: window }));
    });
    expect(onBlockReply).not.toHaveBeenCalled();
    fromFrame(frame, { __aryama: tokenOf(frame), type: 'reply', text: 'Tip is 6' });
    expect(onBlockReply).toHaveBeenCalledWith('Tip is 6', [], {
      replyTo: { message_id: 'm1', block_index: 0, kind: 'app' },
    });
  });

  it('ignores replies in an older or answered reply', () => {
    const onBlockReply = vi.fn();
    const { unmount } = render(<MessageContent content={APP} messageId="m1" blockMode="expired" onBlockReply={onBlockReply} />);
    let frame = screen.getByTestId('app-frame');
    fromFrame(frame, { __aryama: tokenOf(frame), type: 'reply', text: 'x' });
    unmount();
    const { container } = render(
      <MessageContent content={APP} messageId="m1" blockMode="open" blockReplies={{ 0: 'done' }} onBlockReply={onBlockReply} />
    );
    expect(status(container)).toBe('answered');
    frame = screen.getByTestId('app-frame');
    fromFrame(frame, { __aryama: tokenOf(frame), type: 'reply', text: 'x' });
    expect(onBlockReply).not.toHaveBeenCalled();
  });

  it('sizes to its content within limits and shows script errors', () => {
    render(<MessageContent content={APP} />);
    const frame = screen.getByTestId('app-frame');
    fromFrame(frame, { __aryama: tokenOf(frame), type: 'height', h: 300 });
    expect(frame.style.height).toBe('300px');
    fromFrame(frame, { __aryama: tokenOf(frame), type: 'height', h: 5000 });
    expect(frame.style.height).toBe('640px');
    fromFrame(frame, { __aryama: tokenOf(frame), type: 'error', message: 'x is not defined' });
    expect(screen.getByRole('status')).toHaveTextContent('Script error: x is not defined');
  });

  it('CODE shows the source, RELOAD runs it again', () => {
    render(<MessageContent content={APP} />);
    const first = tokenOf(screen.getByTestId('app-frame'));
    fireEvent.click(screen.getByRole('button', { name: 'More actions' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Code' }));
    expect(screen.getByTestId('block-source')).toHaveTextContent("aryama.reply('hi')");
    fireEvent.click(screen.getByRole('button', { name: 'More actions' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Reload' }));
    expect(tokenOf(screen.getByTestId('app-frame'))).not.toBe(first);
  });
});
