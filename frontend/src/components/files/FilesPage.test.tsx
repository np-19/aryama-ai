import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FilesPage } from './FilesPage';
import { apiRequest } from '../../lib/api';
import { useAuthStore } from '../../store/useAuthStore';

vi.mock('../../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/api')>();
  return {
    ...actual,
    apiRequest: vi.fn(),
  };
});

const renderFiles = () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <FilesPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
};

describe('FilesPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useAuthStore.setState({ status: 'authenticated', token: 'tok', user: { id: 'u1', email: 'u1@aryama.ai' } });
  });

  it('renders storage summary, lists files, and deletes a file', async () => {
    const user = userEvent.setup();
    vi.mocked(apiRequest).mockImplementation((async (url: string, opts?: { method?: string }) => {
      if (url.startsWith('/api/files?') || url === '/api/files') {
        return {
          items: [
            {
              id: 'f1',
              filename: 'notes.pdf',
              mime_type: 'application/pdf',
              size_bytes: 2048,
              origin: 'chat_document',
              is_image: false,
              session_id: 's1',
              session_title: 'Study chat',
              created_at: new Date().toISOString(),
              download_path: '/api/files/f1/download',
              can_save_to_space: true,
            },
          ],
          total: 1,
          has_more: false,
          summary: {
            used_bytes: 2048,
            pending_bytes: 0,
            quota_bytes: 500 * 1024 * 1024,
            file_count: 1,
            pending_count: 0,
            max_files: 500,
            by_origin: {
              space_file: { bytes: 0, count: 0 },
              chat_document: { bytes: 2048, count: 1 },
              chat_image: { bytes: 0, count: 0 },
              generated_output: { bytes: 0, count: 0 },
            },
          },
        };
      }
      if (url === '/api/spaces') {
        return [];
      }
      if (url === '/api/files/f1' && opts?.method === 'DELETE') {
        return { status: 'deleted', id: 'f1', freed_bytes: 2048 };
      }
      return {};
    }) as typeof apiRequest);

    renderFiles();
    expect(await screen.findByText('notes.pdf')).toBeInTheDocument();
    expect(screen.getByRole('progressbar', { name: 'Storage quota used' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Delete notes.pdf' }));
    await user.click(await screen.findByRole('button', { name: 'Delete file' }));

    await waitFor(() => {
      expect(apiRequest).toHaveBeenCalledWith('/api/files/f1', { method: 'DELETE' });
    });
  });

  it('confirms and submits only files selected in the current results', async () => {
    const user = userEvent.setup();
    vi.mocked(apiRequest).mockImplementation(async (url: string) => {
      if (url === '/api/files/bulk-delete') return { deleted_ids: ['bravo'], freed_bytes: 1024 };
      if (!url.startsWith('/api/files?')) return [];
      const search = new URL(url, 'http://test').searchParams.get('q');
      const id = search ? 'bravo' : 'alpha';
      return {
        items: [{
          id, filename: `${id}.pdf`, origin: 'chat_document', size_bytes: 1024,
          is_image: false, created_at: '2026-01-01T00:00:00Z',
        }],
      };
    });

    renderFiles();
    await user.click(await screen.findByRole('checkbox', { name: 'Select alpha.pdf' }));
    await user.type(screen.getByRole('textbox', { name: 'Search files' }), 'bravo');
    expect(await screen.findByRole('checkbox', { name: 'Select bravo.pdf' })).not.toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Select all files' })).not.toBeChecked();
    expect(screen.queryByRole('button', { name: 'Delete selected' })).not.toBeInTheDocument();

    await user.click(screen.getByRole('checkbox', { name: 'Select all files' }));
    await user.click(screen.getByRole('button', { name: 'Delete selected' }));
    expect(screen.getByRole('dialog')).toHaveTextContent('bravo.pdf');
    await user.click(screen.getByRole('button', { name: 'Delete files' }));
    expect(apiRequest).toHaveBeenCalledWith('/api/files/bulk-delete', {
      method: 'POST', body: { ids: ['bravo'] },
    });
  });

  it('uses custom Select for sorting and SearchField for filtering', async () => {
    const user = userEvent.setup();
    vi.mocked(apiRequest).mockImplementation((async (url: string) => {
      if (url.startsWith('/api/files')) {
        return {
          items: [],
          total: 0,
          has_more: false,
          summary: {
            used_bytes: 0,
            pending_bytes: 0,
            quota_bytes: 500 * 1024 * 1024,
            file_count: 0,
            pending_count: 0,
            max_files: 500,
            by_origin: {
              space_file: { bytes: 0, count: 0 },
              chat_document: { bytes: 0, count: 0 },
              chat_image: { bytes: 0, count: 0 },
              generated_output: { bytes: 0, count: 0 },
            },
          },
        };
      }
      return [];
    }) as typeof apiRequest);

    renderFiles();

    const sortTrigger = screen.getByRole('combobox', { name: 'Sort files' });
    expect(sortTrigger).toHaveTextContent('Largest first');

    await user.click(sortTrigger);
    const listbox = await screen.findByRole('listbox', { name: 'Sort files' });
    expect(listbox).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Largest first' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Newest first' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Oldest first' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Name (A–Z)' })).toBeInTheDocument();

    await user.click(screen.getByRole('option', { name: 'Newest first' }));
    expect(sortTrigger).toHaveTextContent('Newest first');

    await waitFor(() => {
      expect(vi.mocked(apiRequest).mock.calls.some(([url]) => String(url).includes('sort=newest'))).toBe(true);
    });

    const searchInput = screen.getByRole('textbox', { name: 'Search files' });
    await user.type(searchInput, 'notes');

    await waitFor(() => {
      expect(vi.mocked(apiRequest).mock.calls.some(([url]) => String(url).includes('q=notes'))).toBe(true);
    });
  });

  it('loads additional pages with offset, deduplicates items, and allows bulk deletion from page 2', async () => {
    const user = userEvent.setup();
    vi.mocked(apiRequest).mockImplementation((async (url: string) => {
      if (url === '/api/files/bulk-delete') return { deleted_ids: ['p2-file'], freed_bytes: 2048 };
      if (url.startsWith('/api/files')) {
        const parsed = new URL(url, 'http://test');
        const offset = Number(parsed.searchParams.get('offset') || '0');
        if (offset === 0) {
          return {
            items: [{
              id: 'p1-file', filename: 'page1.pdf', origin: 'chat_document', size_bytes: 1024,
              is_image: false, created_at: '2026-01-01T00:00:00Z',
            }],
            total: 2,
            has_more: true,
          };
        }
        return {
          items: [
            {
              id: 'p1-file', filename: 'page1.pdf', origin: 'chat_document', size_bytes: 1024,
              is_image: false, created_at: '2026-01-01T00:00:00Z',
            },
            {
              id: 'p2-file', filename: 'page2.pdf', origin: 'chat_document', size_bytes: 2048,
              is_image: false, created_at: '2026-01-01T00:00:00Z',
            },
          ],
          total: 2,
          has_more: false,
        };
      }
      return [];
    }) as typeof apiRequest);

    renderFiles();
    expect(await screen.findByText('page1.pdf')).toBeInTheDocument();
    expect(screen.getByText('Showing 1 of 2 files')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Load more files' }));
    expect(await screen.findByText('page2.pdf')).toBeInTheDocument();
    expect(screen.getAllByText('page1.pdf')).toHaveLength(1);
    expect(screen.queryByRole('button', { name: 'Load more files' })).not.toBeInTheDocument();

    await user.click(screen.getByRole('checkbox', { name: 'Select page2.pdf' }));
    await user.click(screen.getByRole('button', { name: 'Delete selected' }));
    await user.click(screen.getByRole('button', { name: 'Delete files' }));
    expect(apiRequest).toHaveBeenCalledWith('/api/files/bulk-delete', {
      method: 'POST', body: { ids: ['p2-file'] },
    });
  });
});
