import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Outlet, Route, Routes } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ChatView } from './ChatView';
import { useWorkspaceRoute } from '../../hooks/useWorkspaceRoute';
import { useAuthStore } from '../../store/useAuthStore';
import { useChatStore } from '../../store/useChatStore';

const Workspace = () => <Outlet context={useWorkspaceRoute()} />;

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const NEW = [
  { id: 'u2', role: 'user', content: 'Edited question', versions: ['u1', 'u2'] },
  { id: 'm2', role: 'model', content: 'New answer' }
];
const OLD = [
  { id: 'u1', role: 'user', content: 'First question', versions: ['u1', 'u2'] },
  { id: 'm1', role: 'model', content: 'Old answer' },
  { id: 'u3', role: 'user', content: 'Old follow-up' },
  { id: 'm3', role: 'model', content: 'Old follow-up answer' }
];

describe('Versions of a prompt or reply', () => {
  let calls: string[];
  let history: typeof NEW;
  let streamEvents: Array<Record<string, unknown>> | null;
  beforeEach(() => {
    calls = [];
    history = NEW;
    streamEvents = null;
    Element.prototype.scrollTo ??= () => {};
    Element.prototype.scrollIntoView ??= () => {};
    useAuthStore.setState({ token: 'tok', user: { id: 'u-1', email: 'a@b.c' }, status: 'authenticated' });
    useChatStore.setState({ isStreaming: false, prompt: '' });
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      const u = String(url);
      calls.push(`${init?.method || 'GET'} ${u}`);
      if (u.includes('/versions/')) return json({ messages: u.endsWith('/u1') ? OLD : NEW });
      if (u.includes('/api/chat/stream')) {
        const enc = new TextEncoder();
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            for (const e of [{ type: 'session_init', session_id: 'abc' }, ...(streamEvents || [])]) {
              controller.enqueue(enc.encode(`data: ${JSON.stringify(e)}\n\n`));
            }
            if (streamEvents) controller.close();
            init?.signal?.addEventListener('abort', () =>
              controller.error(new DOMException('The operation was aborted.', 'AbortError'))
            );
          }
        });
        return new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
      }
      if (/\/sessions\/abc$/.test(u)) return json({ session: { id: 'abc', title: 'T' }, messages: history });
      return json([]);
    });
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
  });
  afterEach(() => {
    vi.restoreAllMocks();
    act(() => useChatStore.getState().resetTurn());
  });

  it('shows the earlier prompt with everything that followed it, and comes back', async () => {
    const user = userEvent.setup();
    await screen.findByText('New answer');
    // Only the message that has versions gets a switcher.
    const group = screen.getByRole('group', { name: 'Versions of this prompt' });
    expect(within(group).getByText('2/2')).toBeInTheDocument();
    expect(screen.queryByRole('group', { name: 'Versions of this reply' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Next prompt version' })).toBeDisabled();

    await user.click(screen.getByRole('button', { name: 'Previous prompt version' }));
    await screen.findByText('Old follow-up answer');
    expect(screen.queryByText('New answer')).toBeNull();
    expect(screen.getByText('1/2')).toBeInTheDocument();
    expect(calls.some((c) => /^POST .*\/sessions\/abc\/versions\/u1$/.test(c))).toBe(true);

    await user.click(screen.getByRole('button', { name: 'Next prompt version' }));
    await screen.findByText('New answer');
  });

  it('brings the reply back when a regenerate is stopped before any text', async () => {
    const user = userEvent.setup();
    await screen.findByText('New answer');
    await user.click(screen.getByRole('button', { name: 'Regenerate' }));
    await waitFor(() => expect(screen.queryByText('New answer')).toBeNull());
    expect(screen.getByRole('button', { name: 'Previous prompt version' })).toBeDisabled();
    await user.click(await screen.findByRole('button', { name: 'Stop generation' }));
    await screen.findByText('New answer');
  });

  it('replaces the latest reply without adding a version switcher', async () => {
    const user = userEvent.setup();
    await screen.findByText('New answer');
    streamEvents = [{ type: 'token', text: 'Regenerated answer' }, { type: 'done', message_id: 'm2' }];
    history = [NEW[0], { ...NEW[1], content: 'Regenerated answer' }];
    await user.click(screen.getByRole('button', { name: 'Regenerate' }));
    expect(await screen.findByText('Regenerated answer')).toBeInTheDocument();
    expect(screen.queryByText('New answer')).toBeNull();
    expect(screen.queryByRole('group', { name: 'Versions of this reply' })).toBeNull();
    expect(screen.getByRole('group', { name: 'Versions of this prompt' })).toBeInTheDocument();
  });

  it('restores the saved reply after an error partway through regeneration', async () => {
    const user = userEvent.setup();
    await screen.findByText('New answer');
    streamEvents = [{ type: 'token', text: 'Incomplete answer' }, { type: 'error', message: 'Model down' }];
    await user.click(screen.getByRole('button', { name: 'Regenerate' }));
    await screen.findByText('Model down');
    expect(await screen.findByText('New answer')).toBeInTheDocument();
    expect(screen.queryByText('Incomplete answer')).toBeNull();
    expect(useChatStore.getState().prompt).toBe('');
  });

  it('brings the thread back when an edit fails, and Retry sends the edit again', async () => {
    const user = userEvent.setup();
    streamEvents = [{ type: 'error', message: 'Model down' }];
    await screen.findByText('New answer');
    await user.click(screen.getByRole('button', { name: 'Edit' }));
    const box = screen.getByRole('textbox', { name: 'Edit message' });
    await user.clear(box);
    await user.type(box, 'Third try');
    await user.click(screen.getByRole('button', { name: 'Save and send' }));
    await screen.findByText('Model down');
    expect(await screen.findByText('New answer')).toBeInTheDocument();
    expect(useChatStore.getState().prompt).toBe('');

    streamEvents = null;
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('Third try')).toBeInTheDocument();
    expect(screen.queryByText('New answer')).toBeNull();
  });
});
