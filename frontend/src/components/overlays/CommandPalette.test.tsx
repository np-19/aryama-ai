import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { CommandPalette } from './CommandPalette';
import { useAuthStore } from '../../store/useAuthStore';
import { useUIStore } from '../../store/useUIStore';

const json = (body: unknown) =>
  new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });

const renderPalette = () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/quick-chat']}>
        <CommandPalette />
      </MemoryRouter>
    </QueryClientProvider>
  );
};

describe('CommandPalette', () => {
  beforeEach(() => {
    localStorage.clear();
    useAuthStore.setState({ token: 'tok', user: { id: 'u1', email: 'test@example.com' }, status: 'authenticated' });
    useUIStore.setState({ commandOpen: true });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    useUIStore.setState({ commandOpen: false });
    localStorage.clear();
  });

  it('places Recent chats and Matching chats below Actions so actions do not jump', async () => {
    const now = new Date().toISOString();
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url: string | URL | Request) => {
      const u = String(url);
      if (u.includes('/api/spaces')) {
        return json([{ id: 'sp-1', name: 'Switch Space', updated_at: now }]);
      }
      if (u.includes('/api/chat/sessions')) {
        return json([{ id: 'c1', title: 'Switch check', space_id: null, updated_at: now, created_at: now }]);
      }
      if (u.includes('/api/chat/search')) {
        return json([
          {
            session_id: 'c2',
            title: 'Switch theme handler',
            snippet: 'Switch dark theme',
            match_type: 'hybrid',
            updated_at: now
          }
        ]);
      }
      return json([]);
    });

    const user = userEvent.setup();
    renderPalette();

    const dialog = await screen.findByRole('dialog', { name: 'Search workspace' });
    expect(await within(dialog).findByText('Switch check')).toBeInTheDocument();

    const initialGroups = within(dialog).getAllByRole('group').map((g) => g.getAttribute('aria-label'));
    expect(initialGroups).toEqual(['Spaces', 'Actions', 'Recent chats']);

    const searchInput = within(dialog).getByRole('combobox', { name: 'Search Spaces, chats, or commands' });
    await user.type(searchInput, 'switch');

    expect(await within(dialog).findByText('Switch theme handler')).toBeInTheDocument();
    const searchGroups = within(dialog).getAllByRole('group').map((g) => g.getAttribute('aria-label'));
    expect(searchGroups).toEqual(['Spaces', 'Actions', 'Matching chats']);
  });
});
