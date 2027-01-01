import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FilePickerDialog } from './FilePickerDialog';
import { apiRequest } from '../../lib/api';
import { useAuthStore } from '../../store/useAuthStore';

vi.mock('../../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/api')>();
  return { ...actual, apiRequest: vi.fn() };
});

describe('FilePickerDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useAuthStore.setState({ status: 'authenticated', token: 'tok', user: { id: 'u1', email: 'u1@aryama.ai' } });
  });

  it('loads page 2, preserves selection across search, and attaches selected files', async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    const onClose = vi.fn();

    vi.mocked(apiRequest).mockImplementation((async (url: string) => {
      const parsed = new URL(url, 'http://test');
      const offset = Number(parsed.searchParams.get('offset') || '0');
      const q = parsed.searchParams.get('q') || '';
      if (q === 'beta') {
        return {
          items: [{
            id: 'f2', filename: 'beta.pdf', mime_type: 'application/pdf', size_bytes: 2048,
            origin: 'chat_document', is_image: false, created_at: '2026-01-01T00:00:00Z',
            download_path: '/api/files/f2/download', can_save_to_space: true,
          }],
          total: 1,
          has_more: false,
        };
      }
      if (offset === 0) {
        return {
          items: [{
            id: 'f1', filename: 'alpha.pdf', mime_type: 'application/pdf', size_bytes: 1024,
            origin: 'chat_document', is_image: false, created_at: '2026-01-01T00:00:00Z',
            download_path: '/api/files/f1/download', can_save_to_space: true,
          }],
          total: 2,
          has_more: true,
        };
      }
      return {
        items: [{
          id: 'f2', filename: 'beta.pdf', mime_type: 'application/pdf', size_bytes: 2048,
          origin: 'chat_document', is_image: false, created_at: '2026-01-01T00:00:00Z',
          download_path: '/api/files/f2/download', can_save_to_space: true,
        }],
        total: 2,
        has_more: false,
      };
    }) as typeof apiRequest);

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <FilePickerDialog open onClose={onClose} onSelect={onSelect} supportsVision maxSelect={5} />
      </QueryClientProvider>,
    );

    expect(await screen.findByText('alpha.pdf')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Load more' }));
    expect(await screen.findByText('beta.pdf')).toBeInTheDocument();

    await user.click(screen.getByLabelText(/beta\.pdf/i));
    await user.type(screen.getByRole('textbox', { name: 'Search uploaded files' }), 'beta');
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Attach (1)' })).toBeEnabled();
    });

    await user.click(screen.getByRole('button', { name: 'Attach (1)' }));
    expect(onSelect).toHaveBeenCalledWith([expect.objectContaining({ id: 'f2', filename: 'beta.pdf' })]);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
