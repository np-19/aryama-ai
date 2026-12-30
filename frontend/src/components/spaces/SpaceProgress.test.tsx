import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SpaceProgress } from './SpaceProgress';
import { apiRequest } from '../../lib/api';
import { useAuthStore } from '../../store/useAuthStore';
import { usePendingDeletes } from '../../lib/deleteWithUndo';
import type { Space, SpaceProgressItem } from '../../types/api';

vi.mock('../../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/api')>();
  return {
    ...actual,
    apiRequest: vi.fn(),
  };
});

const baseSpace: Space = {
  id: 'space-1',
  name: 'Systems Programming',
  memory_mode: 'default',
};

const renderWithClient = (ui: React.ReactNode) => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
};

describe('SpaceProgress', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useAuthStore.setState({
      status: 'authenticated',
      token: 'tok',
      user: { id: 'u1', email: 'test@aryama.ai' },
    });
  });

  it('renders grouped items, shows learning-off notice, and supports adding, updating, and deleting', async () => {
    const user = userEvent.setup();
    let items: SpaceProgressItem[] = [
      {
        id: 'p1',
        space_id: 'space-1',
        topic_key: '1 1 data representation',
        topic: '1.1 Data Representation',
        section: 'Phase 1',
        level: 'covered',
        notes: 'Bits and IEEE 754',
        next_step: '1.2 Machine Architecture',
        updated_at: new Date().toISOString(),
      },
    ];

    vi.mocked(apiRequest).mockImplementation((async (path: string, options?: { method?: string; body?: Record<string, unknown> }) => {
      if (path === '/api/memory/settings') {
        return { memory_enabled: true, memory_learning: false };
      }
      if (path === '/api/spaces/space-1/progress' && (!options?.method || options.method === 'GET')) {
        return { items };
      }
      if (path === '/api/spaces/space-1/progress' && options?.method === 'POST') {
        const created: SpaceProgressItem = {
          id: 'p2',
          space_id: 'space-1',
          topic_key: '1 2 machine architecture',
          topic: String(options.body?.topic ?? ''),
          section: String(options.body?.section ?? ''),
          level: (options.body?.level as SpaceProgressItem['level']) ?? 'introduced',
          notes: String(options.body?.notes ?? ''),
          next_step: String(options.body?.next_step ?? ''),
          updated_at: new Date().toISOString(),
        };
        items = [...items, created];
        return created;
      }
      if (path === '/api/spaces/space-1/progress/p1' && options?.method === 'PATCH') {
        items = items.map((it) => (it.id === 'p1' ? { ...it, ...(options.body as Partial<SpaceProgressItem>) } : it));
        return items[0];
      }
      if (path === '/api/spaces/space-1/progress/p1' && options?.method === 'DELETE') {
        items = items.filter((it) => it.id !== 'p1');
        return { status: 'deleted', id: 'p1' };
      }
      return {};
    }) as typeof apiRequest);

    renderWithClient(<SpaceProgress space={baseSpace} />);

    expect(await screen.findByText('1.1 Data Representation')).toBeInTheDocument();
    expect(screen.getByText('Phase 1')).toBeInTheDocument();
    expect(screen.getByText(/Automatic background extraction is paused/)).toBeInTheDocument();

    // Inline status change
    const statusSelect = screen.getByLabelText('Status for 1.1 Data Representation');
    await user.click(statusSelect);
    await user.click(screen.getByRole('option', { name: 'Independent' }));
    await waitFor(() => {
      expect(apiRequest).toHaveBeenCalledWith('/api/spaces/space-1/progress/p1', {
        method: 'PATCH',
        body: { level: 'independent' },
      });
    });

    // Add topic via modal
    await user.click(screen.getByRole('button', { name: 'Add topic' }));
    await user.type(screen.getByLabelText('Topic'), '1.2 Machine Architecture');
    await user.type(screen.getByLabelText('Section (optional)'), 'Phase 1');
    const dialog = screen.getByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Add topic' }));

    await waitFor(() => {
      expect(apiRequest).toHaveBeenCalledWith('/api/spaces/space-1/progress', expect.objectContaining({
        method: 'POST',
      }));
    });
    expect(await screen.findByLabelText('Status for 1.2 Machine Architecture')).toBeInTheDocument();

    // Delete topic
    await user.click(screen.getByRole('button', { name: 'Remove 1.1 Data Representation' }));
    await user.click(screen.getByRole('button', { name: 'Remove' }));
    await waitFor(() => {
      expect(apiRequest).toHaveBeenCalledWith('/api/spaces/space-1/progress/p1', { method: 'DELETE' });
    });
  });

  it('hides progress items exclusive to pendingDeletes and keeps multi-session items visible', async () => {
    usePendingDeletes.setState({ ids: new Set(['chat-1']) });
    const items: SpaceProgressItem[] = [
      {
        id: 'p1',
        space_id: 'space-1',
        topic_key: 'chat topic',
        topic: 'Chat 1 Topic',
        section: '',
        level: 'introduced',
        notes: '',
        next_step: '',
        source_session_id: 'chat-1',
        exclusive_session_id: 'chat-1',
      },
      {
        id: 'p2',
        space_id: 'space-1',
        topic_key: 'shared topic',
        topic: 'Shared Topic',
        section: '',
        level: 'covered',
        notes: '',
        next_step: '',
        source_session_id: 'chat-1',
        exclusive_session_id: null,
      },
      {
        id: 'p3',
        space_id: 'space-1',
        topic_key: 'manual topic',
        topic: 'Manual Topic',
        section: '',
        level: 'planned',
        notes: '',
        next_step: '',
        source_session_id: null,
        exclusive_session_id: null,
      },
    ];
    vi.mocked(apiRequest).mockImplementation((async (path: string) => {
      if (path === '/api/memory/settings') return { memory_enabled: true, memory_learning: true };
      if (path === '/api/spaces/space-1/progress') return { items };
      return {};
    }) as typeof apiRequest);

    renderWithClient(<SpaceProgress space={baseSpace} />);

    expect(await screen.findByText('Manual Topic')).toBeInTheDocument();
    expect(screen.getByText('Shared Topic')).toBeInTheDocument();
    expect(screen.queryByText('Chat 1 Topic')).not.toBeInTheDocument();

    usePendingDeletes.getState().remove('chat-1');
    expect(await screen.findByText('Chat 1 Topic')).toBeInTheDocument();
  });
});
