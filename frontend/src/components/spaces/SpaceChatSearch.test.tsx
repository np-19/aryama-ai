import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { SpaceChatSearch, type SpaceChatSearchProps } from './SpaceChatSearch';
import { useAuthStore } from '../../store/useAuthStore';

const json = (body: unknown) =>
  new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });

const pageJson = (items: unknown[], { nextCursor = null, hasMore = false }: { nextCursor?: string | null; hasMore?: boolean } = {}) =>
  json({ items, next_cursor: nextCursor, has_more: hasMore });

const renderSpaceChats = (props: Partial<SpaceChatSearchProps> = {}) => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <SpaceChatSearch spaceId="sp-1" spaceName="Backend Engineering" {...props} />
      </MemoryRouter>
    </QueryClientProvider>
  );
};

describe('SpaceChatSearch', () => {
  beforeEach(() => {
    localStorage.clear();
    useAuthStore.setState({ token: 'tok', user: { id: 'u1', email: 'test@example.com' }, status: 'authenticated' });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it('caps Space chat preview to 5 items without an extra preview fetch and opens a Space-scoped More modal', async () => {
    const now = new Date().toISOString();
    const allChats = Array.from({ length: 26 }, (_, idx) => ({
      id: `s${idx + 1}`,
      title: `API Thread ${idx + 1}`,
      space_id: 'sp-1',
      updated_at: now,
      created_at: now
    }));

    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      const u = String(url);
      if (u.includes('/api/chat/sessions/page')) {
        const parsed = new URL(u, 'http://localhost');
        const cursor = parsed.searchParams.get('cursor');
        if (cursor === 'cur-25') {
          return pageJson(allChats.slice(25), { nextCursor: null, hasMore: false });
        }
        return pageJson(allChats.slice(0, 25), { nextCursor: 'cur-25', hasMore: true });
      }
      if (u.includes('/api/chat/search')) {
        return json([
          {
            session_id: 's26',
            title: 'API Thread 26',
            snippet: 'Pool timeout tuning',
            match_type: 'keyword',
            updated_at: now
          }
        ]);
      }
      return json([]);
    });

    const user = userEvent.setup();
    renderSpaceChats({ sessions: allChats.slice(0, 5), hasMore: true });

    expect(screen.getByText('API Thread 1')).toBeInTheDocument();
    expect(screen.getByText('API Thread 5')).toBeInTheDocument();
    expect(screen.queryByText('API Thread 6')).not.toBeInTheDocument();
    // No redundant /api/chat/sessions/page request when Space detail already supplied preview + hasMore
    expect(fetchMock.mock.calls.some(([u]) => String(u).includes('/api/chat/sessions/page'))).toBe(false);

    await user.click(screen.getByRole('button', { name: /More/i }));
    const dialog = await screen.findByRole('dialog', { name: 'Chats in Backend Engineering' });
    expect(await within(dialog).findByText('API Thread 1')).toBeInTheDocument();

    await user.click(within(dialog).getByRole('button', { name: 'Load more' }));

    await waitFor(() => {
      const pageCalls = fetchMock.mock.calls.filter(([u]) => String(u).includes('/api/chat/sessions/page'));
      expect(pageCalls.some(([u]) => String(u).includes('cursor=cur-25'))).toBe(true);
      expect(pageCalls.every(([u]) => String(u).includes('space_id=sp-1') && !String(u).includes('quick_only=true'))).toBe(true);
    });

    const modalInput = within(dialog).getByRole('combobox', { name: 'Search Backend Engineering' });
    await user.type(modalInput, 'timeout');
    expect(await within(dialog).findByText('API Thread 26')).toBeInTheDocument();
    expect(within(dialog).getByText('Pool timeout tuning')).toBeInTheDocument();
    expect(within(dialog).queryByText('Exact')).not.toBeInTheDocument();
    expect(
      fetchMock.mock.calls.some(([u]) =>
        String(u).includes('/api/chat/search') &&
        String(u).includes('space_id=sp-1') &&
        !String(u).includes('quick_only=true')
      )
    ).toBe(true);
  });
});
