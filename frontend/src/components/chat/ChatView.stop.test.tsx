import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Link, MemoryRouter, Outlet, Route, Routes } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ChatView } from './ChatView';
import { useWorkspaceRoute } from '../../hooks/useWorkspaceRoute';
import { useAuthStore } from '../../store/useAuthStore';
import { useChatStore } from '../../store/useChatStore';

const Workspace = () => (
  <>
    <Link to="/c/other">Open another chat</Link>
    <Outlet context={useWorkspaceRoute()} />
  </>
);

const json = (body: unknown): Response =>
  new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });

// An SSE stream that sends a session_init and one token, then stays open until aborted.
const openStream = (signal: AbortSignal | null | undefined, sessionId: string, token: string): Response => {
  const enc = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(
        enc.encode(`data: ${JSON.stringify({ type: 'session_init', session_id: sessionId })}\n\n`)
      );
      if (token) {
        controller.enqueue(enc.encode(`data: ${JSON.stringify({ type: 'token', text: token })}\n\n`));
      }
      signal?.addEventListener('abort', () =>
        controller.error(new DOMException('The operation was aborted.', 'AbortError'))
      );
    }
  });
  return new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
};

const renderAt = (path: string) =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route element={<Workspace />}>
            <Route path="/" element={<ChatView />} />
            <Route path="/c/:sessionId" element={<ChatView />} />
          </Route>
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  );

describe('Stop generation', () => {
  let streamSignal: AbortSignal | null | undefined;
  let newChat: boolean;
  let token: string;
  let fetchSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    streamSignal = null;
    newChat = false;
    token = 'Partial reply';
    Element.prototype.scrollTo ??= () => {};
    Element.prototype.scrollIntoView ??= () => {};
    useAuthStore.setState({ token: 'tok', user: { id: 'u-1', email: 'a@b.c' }, status: 'authenticated' });
    useChatStore.setState({ isStreaming: false, prompt: '' });
    fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      const u = String(url);
      if (u.includes('/api/chat/stream')) {
        streamSignal = init?.signal;
        return openStream(init?.signal, 'abc', token);
      }
      if (/\/api\/chat\/sessions\/abc$/.test(u)) {
        // A brand-new chat's session is still loading while its first reply streams.
        if (newChat) await new Promise((r) => setTimeout(r, 300));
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

  for (const [name, path] of [
    ['a new chat', '/'],
    ['an existing chat', '/c/abc']
  ] as const) {
    it(`stops the reply in ${name}`, async () => {
      newChat = path === '/';
      const user = userEvent.setup();
      const stopNodes = new Set<Element>();
      const observer = new MutationObserver(() => {
        const node = document.querySelector('button[aria-label="Stop generation"]');
        if (node) stopNodes.add(node);
      });
      observer.observe(document.body, { childList: true, subtree: true, attributes: true });
      renderAt(path);
      if (path !== '/') await screen.findByText('Earlier answer');
      await user.type(await screen.findByRole('textbox', { name: 'Message' }), 'Hello there');
      await user.click(screen.getByRole('button', { name: 'Send message' }));

      await screen.findByText(/Partial reply/, {}, { timeout: 3000 });
      // Take the Stop button as the user sees it, then let the new session finish
      // loading before clicking: the button must survive that.
      const stop = await screen.findByRole('button', { name: 'Stop generation' });
      await new Promise((r) => setTimeout(r, 500));
      await user.click(stop);
      observer.disconnect();
      // One Stop button for the whole reply: swapping it mid-stream loses clicks.
      expect(stopNodes.size).toBe(1);
      expect(streamSignal?.aborted).toBe(true);
      await waitFor(() => expect(useChatStore.getState().isStreaming).toBe(false));
      expect(screen.queryByRole('button', { name: 'Stop generation' })).not.toBeInTheDocument();
      // The partial reply stays on screen, marked stopped.
      expect(screen.getByText(/Partial reply/)).toBeInTheDocument();
    });
  }

  it('aborts the active turn when navigating to a different chat', async () => {
    newChat = false;
    const user = userEvent.setup();
    renderAt('/c/abc');
    await screen.findByText('Earlier answer');
    await user.type(screen.getByRole('textbox', { name: 'Message' }), 'Leave this turn');
    await user.click(screen.getByRole('button', { name: 'Send message' }));
    await screen.findByText('Partial reply');

    await user.click(screen.getByRole('link', { name: 'Open another chat' }));

    expect(streamSignal?.aborted).toBe(true);
    expect(screen.queryByText('Partial reply')).toBeNull();
    expect(screen.queryByText('Leave this turn')).toBeNull();
  });

  it('does not resend the message when stopped before any text', async () => {
    token = '';
    newChat = false;
    const user = userEvent.setup();
    renderAt('/c/abc');
    await screen.findByText('Earlier answer');
    const box = screen.getByRole('textbox', { name: 'Message' });
    await user.type(box, 'generate tokens');
    await user.click(screen.getByRole('button', { name: 'Send message' }));
    const stop = await screen.findByRole('button', { name: 'Stop generation' });
    // A native click: the browser's own activation step runs after the handlers, so
    // if the button has turned back into Send by then, it submits the form.
    await act(async () => {
      stop.click();
    });

    await waitFor(() => expect(useChatStore.getState().isStreaming).toBe(false));
    await new Promise((r) => setTimeout(r, 100));
    const streams = fetchSpy.mock.calls.filter((call: unknown[]) => String(call[0]).includes('/api/chat/stream'));
    expect(streams).toHaveLength(1);
    expect(useChatStore.getState().isStreaming).toBe(false);
    expect(box).toHaveValue('generate tokens');
  });

  it('keeps unfinished code on screen after stopping', async () => {
    token = '```app\n<p>Partial app</p>\n```';
    newChat = false;
    const user = userEvent.setup();
    renderAt('/c/abc');
    await screen.findByText('Earlier answer');
    await user.type(screen.getByRole('textbox', { name: 'Message' }), 'Write some code');
    await user.click(screen.getByRole('button', { name: 'Send message' }));
    await screen.findByText(/Partial app/);

    await user.click(screen.getByRole('button', { name: 'Stop generation' }));
    await screen.findByText(/Partial app/);
  });
});
