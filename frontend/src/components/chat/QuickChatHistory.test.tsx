import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Outlet, Route, Routes, useLocation } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { QuickChatHistory } from './QuickChatHistory';
import { useAuthStore } from '../../store/useAuthStore';
import { useChatStore } from '../../store/useChatStore';
import { useWorkspaceRoute } from '../../hooks/useWorkspaceRoute';
import { QUICK_CHAT_PATH } from '../../lib/constants';

const json = (body: unknown): Response =>
  new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });

const pageJson = (
  items: unknown[],
  { nextCursor = null, hasMore = false }: { nextCursor?: string | null; hasMore?: boolean; total?: number } = {}
): Response => json({ items, next_cursor: nextCursor, has_more: hasMore });

const LocationProbe = () => {
  const loc = useLocation();
  return <div data-testid="location-probe">{`${loc.pathname}${loc.search}`}</div>;
};

const Workspace = () => <Outlet context={useWorkspaceRoute()} />;

const renderPage = () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[QUICK_CHAT_PATH]}>
        <Routes>
          <Route element={<Workspace />}>
            <Route path={QUICK_CHAT_PATH} element={<QuickChatHistory />} />
            <Route path="/c/:sessionId" element={<LocationProbe />} />
          </Route>
          <Route path="/uc/:sessionId" element={<LocationProbe />} />
          <Route path="/login" element={<LocationProbe />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  );
};

describe('QuickChatHistory', () => {
  beforeEach(() => {
    localStorage.clear();
    useAuthStore.setState({ token: 'tok', user: { id: 'u-1', email: 'test@example.com' }, status: 'authenticated' });
    useChatStore.setState({ prompt: '', attachments: [], isStreaming: false });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it('opens the saved chat directly from the landing composer', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      const u = String(url);
      if (u.includes('/api/chat/stream')) {
        return new Response('data: {"type":"session_init","session_id":"quick-1"}\n\ndata: {"type":"done"}\n\n', {
          headers: { 'Content-Type': 'text/event-stream' }
        });
      }
      if (u.includes('/api/models')) return json([]);
      if (u.includes('/api/chat/sessions/page')) return pageJson([]);
      if (u.includes('/api/chat/sessions')) return json([]);
      return json([]);
    });

    const user = userEvent.setup();
    renderPage();

    expect(screen.getByRole('tab', { name: 'New chat' })).toHaveAttribute('aria-selected', 'true');
    await user.type(screen.getByRole('textbox', { name: 'Message' }), 'Convert 120 km/h to mph');
    await user.click(screen.getByRole('tab', { name: 'Chats' }));
    expect(await screen.findByText(/No saved Quick Chats yet/i)).toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: 'Message' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: 'New chat' }));
    expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue('Convert 120 km/h to mph');
    await user.click(screen.getByRole('button', { name: 'Send message' }));
    expect(await screen.findByTestId('location-probe')).toHaveTextContent('/c/quick-1');
  });

  it('runs hybrid search scoped to quick chats', async () => {
    const now = new Date().toISOString();
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      const u = String(url);
      if (u.includes('/api/models')) return json([]);
      if (u.includes('/api/chat/sessions/page')) {
        return pageJson([
          { id: 'q1', title: 'Docker compose notes', space_id: null, updated_at: now, created_at: now },
          { id: 's1', title: 'Space only chat', space_id: 'space-1', updated_at: now, created_at: now }
        ]);
      }
      if (u.includes('/api/chat/search')) {
        return json([
          {
            session_id: 'q1',
            title: 'Docker compose notes',
            snippet: 'You: "Use healthcheck in compose"',
            match_type: 'hybrid',
            updated_at: now
          }
        ]);
      }
      return json([]);
    });

    const user = userEvent.setup();
    renderPage();

    expect(await screen.findByText('Docker compose notes')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'All chats' }));
    expect(screen.getByRole('tab', { name: 'Chats' })).toHaveFocus();
    expect(screen.queryByText('Space only chat')).not.toBeInTheDocument();

    const searchBox = screen.getByRole('textbox', { name: 'Search Quick Chats' });
    await user.type(searchBox, 'healthcheck');

    await waitFor(() => {
      expect(fetchMock.mock.calls.some(([u]) => String(u).includes('quick_only=true'))).toBe(true);
    });
    expect(await screen.findByText('You: "Use healthcheck in compose"')).toBeInTheDocument();
    expect(screen.queryByText('Hybrid')).not.toBeInTheDocument();
  });

  it('protects an active guest session instead of overwriting it', () => {
    useAuthStore.setState({ token: null, user: null, status: 'guest' });
    localStorage.setItem('bench.guestSessionId', 'guest-123');

    renderPage();

    expect(screen.getByText('You have an active guest chat')).toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: 'Message' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Resume guest chat/i })).toBeInTheDocument();
  });

  it('caps inline preview to 5 chats, supports rename, single-char filter, retry, and More modal pagination', async () => {
    const now = new Date().toISOString();
    const sessions = Array.from({ length: 26 }, (_, idx) => ({
      id: `q${idx + 1}`,
      title: `Thread ${idx + 1}`,
      space_id: null,
      updated_at: now,
      created_at: now
    }));
    let failSessions = true;
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      const u = String(url);
      if (u.includes('/api/models')) return json([]);
      if (u.includes('/api/chat/sessions/q1') && init?.method === 'PATCH') {
        return json({ id: 'q1', title: 'Renamed Thread 1' });
      }
      if (u.includes('/api/chat/sessions/page')) {
        if (failSessions) {
          return new Response(JSON.stringify({ detail: 'Server error' }), { status: 500 });
        }
        const parsed = new URL(u, 'http://localhost');
        const cursor = parsed.searchParams.get('cursor');
        const limit = Number(parsed.searchParams.get('limit') || '25');
        if (limit <= 5) {
          return pageJson(sessions.slice(0, 5), { nextCursor: 'cur-5', hasMore: true, total: 26 });
        }
        if (cursor === 'cur-25') {
          return pageJson(sessions.slice(25), { nextCursor: null, hasMore: false, total: 26 });
        }
        return pageJson(sessions.slice(0, 25), { nextCursor: 'cur-25', hasMore: true, total: 26 });
      }
      if (u.includes('/api/chat/search')) {
        return json([
          {
            session_id: 'q26',
            title: 'Thread 26',
            snippet: 'Deep dive on indexing',
            match_type: 'semantic',
            updated_at: now
          }
        ]);
      }
      return json([]);
    });

    const user = userEvent.setup();
    renderPage();

    await user.click(screen.getByRole('tab', { name: 'Chats' }));
    expect(await screen.findByText('Could not load your chats.', {}, { timeout: 3500 })).toBeInTheDocument();
    failSessions = false;
    await user.click(screen.getByRole('button', { name: 'Retry' }));

    expect(await screen.findByText('Today')).toBeInTheDocument();
    expect(screen.getByText('Thread 1')).toBeInTheDocument();
    expect(screen.getByText('Thread 5')).toBeInTheDocument();
    expect(screen.queryByText('Thread 6')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /More/i })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Actions for Thread 1' }));
    await user.click(screen.getByRole('menuitem', { name: 'Rename' }));
    const titleInput = screen.getByRole('textbox', { name: 'Chat title' });
    await user.clear(titleInput);
    await user.type(titleInput, 'Renamed Thread 1');
    await user.click(screen.getByRole('button', { name: 'Save title' }));
    await waitFor(() => {
      expect(fetchMock.mock.calls.some(([u, opts]) => String(u).includes('/api/chat/sessions/q1') && opts?.method === 'PATCH')).toBe(true);
    });

    const searchBox = screen.getByRole('textbox', { name: 'Search Quick Chats' });
    await user.type(searchBox, 'z');
    expect(screen.getByText('No matching chats')).toBeInTheDocument();
    expect(screen.getByText(/No recent Quick Chat titles matched “z”/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Search all chats' })).toBeInTheDocument();

    await user.clear(searchBox);
    await user.click(screen.getByRole('button', { name: /More/i }));

    const dialog = await screen.findByRole('dialog', { name: 'All Quick Chats' });
    expect(await within(dialog).findByText('Thread 1')).toBeInTheDocument();
    expect(within(dialog).getByText('Thread 5')).toBeInTheDocument();

    await user.click(within(dialog).getByRole('button', { name: 'Load more' }));
    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(([u]) => String(u).includes('/api/chat/sessions/page') && String(u).includes('cursor=cur-25'))
      ).toBe(true);
    });

    const modalSearch = within(dialog).getByRole('combobox', { name: 'Search Quick Chats' });
    await user.type(modalSearch, 'i');
    expect(await within(dialog).findByText('Thread 26')).toBeInTheDocument();
    expect(within(dialog).getByText('Deep dive on indexing')).toBeInTheDocument();
    expect(within(dialog).queryByText('Topic')).not.toBeInTheDocument();
    expect(
      fetchMock.mock.calls.some(([u]) => String(u).includes('/api/chat/search') && String(u).includes('q=i') && String(u).includes('quick_only=true'))
    ).toBe(true);
  });
});
