import { afterEach, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MessageItem } from './MessageItem';
import { Lightbox } from '../overlays/Lightbox';
import { useUIStore } from '../../store/useUIStore';

afterEach(() => {
  vi.restoreAllMocks();
  useUIStore.setState({ showTurnTokens: false, lightboxUrl: null });
});

it('shows exact total and context counts independently', () => {
  useUIStore.setState({ showTurnTokens: true });
  render(<MessageItem message={{
    id: 'reply', role: 'model', content: 'Cricket result', tools: [], images: [], createdAt: null,
    usage: {
      totalTokens: 90866,
      inputTokens: 90134,
      outputTokens: 732,
      cachedTokens: 0,
      contextTokens: 14187,
      contextWindow: 128000,
      llmCalls: 6,
      estimated: false,
      contextEstimated: false,
      model: null,
      turnNumber: 1,
      isLive: false
    }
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
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    download(this.href, this.download);
  });

  render(<MessageItem message={{
    id: 'message', role: 'user', content: 'Review this', tools: [], images: [], createdAt: null,
    attachments: [{ id: 'file', filename: 'notes.txt', size: 15, download_path: downloadPath }]
  }} />);

  expect(fetchAttachment).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole('button', { name: /notes.txt/ }));
  await waitFor(() => expect(download).toHaveBeenCalledWith(signedUrl, 'notes.txt'));
  expect(fetchAttachment).toHaveBeenCalledWith(expect.stringContaining(downloadPath), expect.anything());
});

it('renders a fenced block as code, never as a diagram', () => {
  const { container } = render(<MessageItem message={{
    id: 'reply', role: 'model', content: '```mermaid\ngraph TD\nA-->B\n```', tools: [], images: [], createdAt: null
  }} />);
  expect(container.querySelector('pre')).toHaveTextContent('graph TD');
  expect(container.querySelector('[data-streamdown="mermaid"]')).toBeNull();
  expect(container.querySelector('.mermaid-view')).toBeNull();
});

it('previews an embedded image by keyboard and preserves its separate linked destination', async () => {
  const user = userEvent.setup();
  const renderReply = () => (
    <>
      <MessageItem message={{
        id: 'reply',
        role: 'model',
        content: '[![Research sketch](/aryama.svg)](/s/research)'
      }} />
      <Lightbox />
    </>
  );
  const { rerender } = render(renderReply());

  const thumbnail = screen.getByRole('button', { name: 'Preview image: Research sketch' });
  expect(thumbnail.closest('a')).toBeNull();
  expect(screen.getByRole('link', { name: 'Open image link' })).toHaveAttribute('href', '/s/research');
  thumbnail.focus();
  await user.keyboard('{Enter}');
  expect(screen.getByRole('link', { name: 'Open original' })).toHaveAttribute('href', '/aryama.svg');
  rerender(renderReply());
  expect(screen.getByRole('button', { name: 'Preview image: Research sketch' })).toBe(thumbnail);
  await user.keyboard('{Escape}');
  expect(thumbnail).toHaveFocus();
});

it('renders a collapsed saved thinking trace that expands on click', async () => {
  const user = userEvent.setup();
  render(<MessageItem message={{
    id: 'reply',
    role: 'model',
    content: 'The answer is 42.',
    reasoning: 'Checking factors of 42.',
    reasoningDurationMs: 4200,
    tools: [],
    images: [],
    createdAt: null
  }} />);

  const toggle = screen.getByRole('button', { name: 'Thought for 4s' });
  expect(toggle).toHaveAttribute('aria-expanded', 'false');
  expect(screen.queryByText('Checking factors of 42.')).not.toBeInTheDocument();

  await user.click(toggle);
  expect(toggle).toHaveAttribute('aria-expanded', 'true');
  expect(screen.getByText('Checking factors of 42.')).toBeInTheDocument();
});

it('shows workspace outputs with authorized download paths only', () => {
  const outputs = ['/api/chat/sessions/abc/messages/def/attachments/123', 'https://example.org'].map(
    (download_path, id) => ({ generated: true, filename: id + '.xlsx', id: String(id), download_path })
  );
  render(<MessageItem message={{
    id: 'answer', role: 'model', content: 'Done', images: [], createdAt: null,
    tools: [{ id: '1', name: 'execute_python_code', args: {}, result: { outputs },
      status: 'completed', duration_ms: 20, engine: null }]
  }} />);
  expect(screen.getByTitle('Download 0.xlsx')).toBeInTheDocument();
  expect(screen.queryByTitle('Download 1.xlsx')).toBeNull();
});

it('places the model display name at the right end of the reply footer', () => {
  const { container } = render(<MessageItem
    message={{ id: 'reply', role: 'model', content: 'Done', tools: [], images: [], createdAt: null, model: 'gemini-3.5-flash-lite' }}
    modelLabel="Gemini 3.5 Flash Lite"
  />);

  const footer = container.querySelector('.chat-air-footer');
  expect(footer).toHaveTextContent('Gemini 3.5 Flash Lite');
  expect(container.querySelector('.chat-turn-label')).not.toHaveTextContent('Gemini 3.5 Flash Lite');
  expect(screen.queryByText('gemini-3.5-flash-lite')).not.toBeInTheDocument();
});

it('shows circular progress on uploading user attachments', () => {
  render(
    <MessageItem
      message={{
        id: 'u1',
        role: 'user',
        content: 'Analyze this',
        attachments: [{ filename: 'report.pdf', size: 1024, uploading: true }],
        tools: [],
        images: [],
        createdAt: null
      }}
    />
  );
  expect(screen.getByRole('status', { name: undefined })).toHaveTextContent('Uploading report.pdf');
});
