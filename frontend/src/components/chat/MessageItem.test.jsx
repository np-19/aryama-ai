import { afterEach, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MessageItem } from './MessageItem';
import { useUIStore } from '../../store/useUIStore';

afterEach(() => {
  vi.restoreAllMocks();
  useUIStore.setState({ showTurnTokens: false });
});

it('shows exact total and context counts independently', () => {
  useUIStore.setState({ showTurnTokens: true });
  render(<MessageItem message={{
    id: 'reply', role: 'model', content: 'Cricket result',
    usage: { totalTokens: 90866, inputTokens: 90134, outputTokens: 732, contextTokens: 14187, llmCalls: 6 }
  }} />);
  expect(screen.getByText(/Turn total 90,866 tokens.*6 model calls/i)).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Context 14,187' })).toHaveAttribute(
    'title', expect.stringContaining('last model call')
  );
});

it('opens a saved file through its chat attachment endpoint', async () => {
  const downloadPath = '/api/chat/sessions/chat/messages/message/attachments/file';
  const signedUrl = 'https://account.r2.cloudflarestorage.com/bucket/file?X-Amz-Expires=300';
  const fetchAttachment = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
    new Response(JSON.stringify({ url: signedUrl }), { headers: { 'Content-Type': 'application/json' } })
  );
  const download = vi.fn();
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function () {
    download(this.href, this.download);
  });

  render(<MessageItem message={{
    id: 'message', role: 'user', content: 'Review this',
    attachments: [{ id: 'file', filename: 'notes.txt', size: 15, download_path: downloadPath }]
  }} />);

  expect(fetchAttachment).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole('button', { name: /notes.txt/ }));
  await waitFor(() => expect(download).toHaveBeenCalledWith(signedUrl, 'notes.txt'));
  expect(fetchAttachment).toHaveBeenCalledWith(expect.stringContaining(downloadPath), expect.anything());
});

it('renders a fenced block as code, never as a diagram', () => {
  const { container } = render(<MessageItem message={{
    id: 'reply', role: 'model', content: '```mermaid\ngraph TD\nA-->B\n```'
  }} />);
  expect(container.querySelector('pre')).toHaveTextContent('graph TD');
  expect(container.querySelector('[data-streamdown="mermaid"]')).toBeNull();
  expect(container.querySelector('.mermaid-view')).toBeNull();
});
