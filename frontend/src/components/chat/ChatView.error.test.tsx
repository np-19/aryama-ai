import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Outlet, Route, Routes } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ChatView } from './ChatView';
import { SpaceView } from '../spaces/SpaceView';
import { QuickChatHistory } from './QuickChatHistory';
import { useWorkspaceRoute } from '../../hooks/useWorkspaceRoute';
import { useAuthStore } from '../../store/useAuthStore';
import { useChatStore } from '../../store/useChatStore';

const Workspace = () => <Outlet context={useWorkspaceRoute()} />;

const json = (body: unknown): Response =>
  new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });

// session_init, then an error event, then the stream closes with no answer.
const failingStream = (userMessageId: string): Response => {
  const events = [
    { type: 'session_init', session_id: 'abc', user_message_id: userMessageId },
    { type: 'error', message: 'LLM Generation Error: 503 UNAVAILABLE' }
  ];
  return new Response(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(''), {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream' }
  });
};

describe('Sending again after a failed turn', () => {
  let streamBodies: FormData[];
  beforeEach(() => {
    streamBodies = [];
    Element.prototype.scrollTo ??= () => {};
    Element.prototype.scrollIntoView ??= () => {};
    useAuthStore.setState({ token: 'tok', user: { id: 'u-1', email: 'a@b.c' }, status: 'authenticated' });
    useChatStore.setState({ isStreaming: false, prompt: '' });
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      const u = String(url);
      if (u.includes('/api/chat/stream')) {
        streamBodies.push(init?.body as FormData);
        return failingStream(`srv-${streamBodies.length}`);
      }
      if (/\/api\/chat\/sessions\/abc$/.test(u)) {
        return json({
          session: { id: 'abc', title: 'T' },
          messages: [
            { id: 'u1', role: 'user', content: 'Earlier question' },
            { id: 'm1', role: 'model', content: 'Earlier answer' }
          ]
        });
      }
      return json([]);
    });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    useChatStore.getState().resetTurn();
  });

  it('moves the unanswered message back into the composer', async () => {
    const user = userEvent.setup();
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter initialEntries={['/c/abc']}>
          <Routes>
            <Route element={<Workspace />}>
              <Route path="/c/:sessionId" element={<ChatView />} />
            </Route>
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    );
    await screen.findByText('Earlier answer');
    const box = screen.getByRole('textbox', { name: 'Message' });
    await user.type(box, 'hi');
    await user.click(screen.getByRole('button', { name: 'Send message' }));

    await screen.findByText(/503 UNAVAILABLE/);
    await waitFor(() => expect(useChatStore.getState().isStreaming).toBe(false));
    // Out of the thread, back in the composer.
    expect(screen.queryByText('hi', { selector: 'p' })).not.toBeInTheDocument();
    expect(box).toHaveValue('hi');

    // Sending it again shows it once, as a fresh message.
    await user.click(screen.getByRole('button', { name: 'Send message' }));
    await waitFor(() => expect(streamBodies).toHaveLength(2));
    await waitFor(() => expect(useChatStore.getState().isStreaming).toBe(false));
    expect(screen.queryAllByText('hi', { selector: 'p' })).toHaveLength(0);
    expect(streamBodies[1].get('truncate_from_message_id')).toBeNull();

    // Retry resends it and clears the composer.
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(streamBodies).toHaveLength(3));
    expect(streamBodies[2].get('prompt')).toBe('hi');
  });

  it('logs SSE model errors to console, renders the request reference, and handles unexpected EOF', async () => {
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    let callCount = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      const u = String(url);
      if (u.includes('/api/chat/stream')) {
        callCount += 1;
        if (callCount === 1) {
          const events = [
            { type: 'session_init', session_id: 'abc', user_message_id: 'srv-ref-1' },
            {
              type: 'error',
              message: 'The model provider rate limit or quota was reached. Try again shortly.',
              code: 'rate_limited',
              retryable: true,
              request_id: 'req-abc12345-xyz'
            }
          ];
          return new Response(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(''), {
            status: 200,
            headers: { 'Content-Type': 'text/event-stream', 'X-Request-ID': 'req-abc12345-xyz' }
          });
        }
        // Second call: stream closes prematurely without error or done event.
        const events = [{ type: 'session_init', session_id: 'abc', user_message_id: 'srv-eof-2' }];
        return new Response(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(''), {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream' }
        });
      }
      if (/\/api\/chat\/sessions\/abc$/.test(u)) {
        return json({
          session: { id: 'abc', title: 'T' },
          messages: [
            { id: 'u1', role: 'user', content: 'Earlier question' },
            { id: 'm1', role: 'model', content: 'Earlier answer' }
          ]
        });
      }
      return json([]);
    });

    const user = userEvent.setup();
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter initialEntries={['/c/abc']}>
          <Routes>
            <Route element={<Workspace />}>
              <Route path="/c/:sessionId" element={<ChatView />} />
            </Route>
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    );

    await screen.findByText('Earlier answer');
    const box = screen.getByRole('textbox', { name: 'Message' });
    await user.type(box, 'test error');
    await user.click(screen.getByRole('button', { name: 'Send message' }));

    await screen.findByText(/rate limit or quota was reached/i);
    expect(screen.getByText('Ref: req-abc1')).toBeInTheDocument();
    expect(consoleSpy).toHaveBeenCalledWith(
      '[chat-stream] model error:',
      expect.objectContaining({ code: 'rate_limited', requestId: 'req-abc12345-xyz' })
    );

    await user.click(screen.getByRole('button', { name: 'Retry' }));
    await screen.findByText(/connection was interrupted before the response completed/i);
    await waitFor(() => expect(useChatStore.getState().isStreaming).toBe(false));
  });

  it.each<[string, string, string | null]>([
    ['Quick Chat', '/quick-chat', null],
    ['Space', '/s/space-1', 'space-1']
  ])('launches a %s prompt once through the saved Chat route', async (_, pathname, spaceId) => {
    const attachment = new File(['120'], 'speed.txt', { type: 'text/plain' });
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      const u = String(url);
      if (u.includes('/api/chat/stream')) {
        streamBodies.push(init?.body as FormData);
        const events = [
          { type: 'session_init', session_id: 'new-sess', user_message_id: 'u-init' },
          { type: 'token', text: '74.56 mph' },
          { type: 'done', message_id: 'm-init', model: 'gemini' }
        ];
        return new Response(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(''), {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream' }
        });
      }
      if (u.endsWith('/api/spaces/space-1')) {
        return json({ space: { id: spaceId, name: 'Space 1' }, sessions: [], files: [] });
      }
      if (/\/api\/chat\/sessions\/new-sess$/.test(u)) {
        return json({
          session: { id: 'new-sess', title: 'Convert' },
          messages: [
            { id: 'u-init', role: 'user', content: 'Convert 120 km/h' },
            { id: 'm-init', role: 'model', content: '74.56 mph' }
          ]
        });
      }
      return json([]);
    });

    render(
      <StrictMode>
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
          <MemoryRouter initialEntries={[pathname]}>
            <Routes>
              <Route element={<Workspace />}>
                <Route path="/quick-chat" element={<QuickChatHistory />} />
                <Route path="/s/:spaceId" element={<SpaceView />} />
                <Route path="/c/:sessionId" element={<ChatView />} />
              </Route>
            </Routes>
          </MemoryRouter>
        </QueryClientProvider>
      </StrictMode>
    );

    const user = userEvent.setup();
    await user.type(await screen.findByRole('textbox', { name: 'Message' }), 'Convert 120 km/h');
    const fileInput = screen.getByRole('form', { name: 'Message composer' }).querySelector<HTMLInputElement>('input[type="file"]');
    if (!fileInput) throw new Error('File input not found');
    await user.upload(fileInput, attachment);
    await user.click(screen.getByRole('button', { name: 'Send message' }));

    await waitFor(() => expect(screen.getByText('74.56 mph')).toBeInTheDocument());
    expect(screen.getByText('Convert 120 km/h')).toBeInTheDocument();
    expect(streamBodies).toHaveLength(1);
    expect(streamBodies[0].get('space_id')).toBe(spaceId);
    const uploaded = streamBodies[0].get('files');
    expect(uploaded instanceof File ? uploaded.name : null).toBe('speed.txt');
  });
});
