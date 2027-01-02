import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SpaceSources } from './SpaceSources';
import { apiRequest, uploadWithProgress } from '../../lib/api';
import { DOC_ACCEPT, MAX_SPACE_FILE_BYTES } from '../../lib/constants';
import { useAuthStore } from '../../store/useAuthStore';
import type { Space, SpaceSource } from '../../types/api';

vi.mock('../../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/api')>();
  return {
    ...actual,
    apiRequest: vi.fn(),
    uploadWithProgress: vi.fn(),
  };
});

const baseSpace: Space = {
  id: 'space-1',
  name: 'Engineering',
  icon: 'code',
};

const renderSources = (sources: SpaceSource[]) => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <SpaceSources space={baseSpace} files={[]} sources={sources} />
    </QueryClientProvider>,
  );
};

describe('SpaceSources', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useAuthStore.setState({ status: 'authenticated', token: 'tok', user: { id: 'u1', email: 'test@aryama.ai' } });
  });

  it('shows Indexing while the server finishes an upload', async () => {
    let finishUpload!: () => void;
    const response = new Promise<void>((resolve) => { finishUpload = resolve; });
    vi.mocked(uploadWithProgress).mockImplementation(async (_path, _form, options) => {
      options?.onProgress?.({ loaded: 45, total: 100, percent: 45 });
      await response;
      return {};
    });

    renderSources([]);
    const file = new File(['pdf'], 'book.pdf', { type: 'application/pdf' });
    fireEvent.drop(screen.getByText('Drop files here, up to 10 at once'), { dataTransfer: { files: [file] } });

    expect(await screen.findByText('Uploading 45%')).toBeInTheDocument();
    expect(screen.getByRole('progressbar', { name: 'Uploading book.pdf' })).toHaveValue(45);
    finishUpload();
    expect(await screen.findByText('Added')).toBeInTheDocument();
  });

  it('shows percentages from the backend while indexing', async () => {
    let finishUpload!: () => void;
    const response = new Promise<void>((resolve) => { finishUpload = resolve; });
    vi.mocked(apiRequest).mockImplementation(async (path) => (
      path.includes('/files/progress/') ? { stage: 'ocr', completed: 3, total: 8 } : {}
    ));
    vi.mocked(uploadWithProgress).mockImplementation(async (_path, _form, options) => {
      options?.onProgress?.({ loaded: 100, total: 100, percent: 100 });
      await response;
      return {};
    });

    renderSources([]);
    const file = new File(['pdf'], 'scan.pdf', { type: 'application/pdf' });
    fireEvent.drop(screen.getByText('Drop files here, up to 10 at once'), { dataTransfer: { files: [file] } });

    expect(await screen.findByText('Reading scanned pages 37%')).toBeInTheDocument();
    expect(uploadWithProgress).toHaveBeenCalledWith(
      expect.stringMatching(/\/files\?upload_id=/), expect.any(FormData), expect.any(Object),
    );
    finishUpload();
    expect(await screen.findByText('Added')).toBeInTheDocument();
  });

  it('hands same-name files to their source IDs in reverse transfer order', async () => {
    const client = new QueryClient();
    const view = (sources: SpaceSource[]) => (
      <QueryClientProvider client={client}>
        <SpaceSources space={baseSpace} files={[]} sources={sources} />
      </QueryClientProvider>
    );
    const source = (id: string, status: SpaceSource['status']): SpaceSource => ({
      id, status, space_id: baseSpace.id, kind: 'file', title: 'same.pdf', config: {},
      item_count: 1, created_at: '', updated_at: '', error_message: status === 'error' ? 'OCR failed' : null
    });
    let finish!: () => void;
    const first = new Promise<void>(resolve => { finish = resolve; });
    vi.mocked(uploadWithProgress).mockImplementationOnce(async () => {
      await first;
      return { source_id: 'a' };
    }).mockResolvedValueOnce({ source_id: 'b' });
    const { rerender } = render(view([]));
    const files = ['one', 'two'].map(text => new File([text], 'same.pdf'));
    fireEvent.drop(screen.getByText('Drop files here, up to 10 at once'), { dataTransfer: { files } });
    await screen.findByText('Queued for indexing');
    rerender(view([source('a', 'queued')]));
    expect(screen.getByText('Queued for indexing')).toBeInTheDocument();
    finish();
    await screen.findByText('Queued for indexing');
    rerender(view([source('a', 'ready'), source('b', 'error')]));
    await waitFor(() => expect(screen.queryByText('File uploads')).toBeNull());
    expect(screen.getAllByText('same.pdf')).toHaveLength(2);
    expect(screen.getByText('Ready')).toBeInTheDocument();
    expect(screen.getByText('OCR failed')).toBeInTheDocument();
  });

  it('shows worker progress for each source after the uploads finish', () => {
    const rows: SpaceSource[] = ['notes.pdf', 'guide.pdf'].map((title, index) => ({
      id: String(index),
      space_id: baseSpace.id,
      title,
      kind: 'file',
      config: {
        file_type: 'pdf',
        index_progress: index === 0
          ? { stage: 'extracting', completed: 2, total: 4 }
          : { stage: 'ocr', completed: 1, total: 5 },
      },
      status: 'syncing',
      item_count: 0,
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z',
    }));

    renderSources(rows);
    expect(screen.getByText('Extracting text 50%')).toBeInTheDocument();
    expect(screen.getByText('Reading scanned pages 20%')).toBeInTheDocument();
    expect(screen.getByRole('progressbar', { name: 'Extracting text for notes.pdf' })).toHaveValue(50);
    expect(screen.getByRole('progressbar', { name: 'Reading scanned pages for guide.pdf' })).toHaveValue(20);
    expect(screen.queryByText(/1 page/)).not.toBeInTheDocument();
  });

  it('rejects oversized files locally and displays server rejection details per file', async () => {
    vi.mocked(uploadWithProgress).mockRejectedValue(new Error('The upload could not be read.'));
    renderSources([]);
    const oversized = new File(['pdf'], 'large.pdf', { type: 'application/pdf' });
    Object.defineProperty(oversized, 'size', { value: MAX_SPACE_FILE_BYTES + 1 });
    const unreadable = new File(['pdf'], 'unreadable.pdf', { type: 'application/pdf' });
    fireEvent.drop(screen.getByText('Drop files here, up to 10 at once'), {
      dataTransfer: { files: [oversized, unreadable] },
    });

    expect(await screen.findByText('This file exceeds the 100 MiB limit.')).toBeInTheDocument();
    expect(await screen.findByText('The upload could not be read.')).toBeInTheDocument();
    expect(uploadWithProgress).toHaveBeenCalledTimes(1);
    expect(screen.getAllByRole('button', { name: 'Retry' })).toHaveLength(2);
  });

  it('retries a failed upload from the queue and shows Retry indexing on errored file sources', async () => {
    const user = userEvent.setup();
    vi.mocked(uploadWithProgress)
      .mockRejectedValueOnce(new Error('Temporary storage error.'))
      .mockResolvedValueOnce({ source_id: 'src-retry' });
    vi.mocked(apiRequest).mockImplementation((async (url: string, opts?: { method?: string }) => {
      if (url === '/api/spaces/space-1/files/uploads' && opts?.method === 'POST') return { mode: 'multipart' };
      if (url === '/api/spaces/space-1/sources/file-err/sync' && opts?.method === 'POST') {
        return { id: 'file-err', space_id: 'space-1', kind: 'file', title: 'Modern_CMake_for_C_2nd_Edition__Rafal_Swidzinski.pdf', status: 'queued', config: {}, item_count: 0, created_at: '', updated_at: '' };
      }
      return null;
    }) as any);

    renderSources([
      {
        id: 'file-err', space_id: 'space-1', kind: 'file',
        title: 'Modern_CMake_for_C_2nd_Edition__Rafal_Swidzinski.pdf',
        status: 'error', config: { file_type: 'pdf' }, item_count: 0,
        error_message: 'File indexing timed out. Retry indexing or try a smaller file.',
        created_at: '', updated_at: '',
      },
    ]);

    const file = new File(['pdf'], 'retry-me.pdf', { type: 'application/pdf' });
    fireEvent.drop(screen.getByText('Drop files here, up to 10 at once'), {
      dataTransfer: { files: [file] },
    });

    expect(await screen.findByText('Temporary storage error.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(uploadWithProgress).toHaveBeenCalledTimes(2));

    await user.click(screen.getByRole('button', { name: 'Retry indexing Modern_CMake_for_C_2nd_Edition__Rafal_Swidzinski.pdf' }));
    await waitFor(() => expect(apiRequest).toHaveBeenCalledWith(
      '/api/spaces/space-1/sources/file-err/sync',
      expect.objectContaining({ method: 'POST' }),
    ));

    await user.click(screen.getByRole('button', { name: 'Remove Modern_CMake_for_C_2nd_Edition__Rafal_Swidzinski.pdf' }));
    expect(await screen.findByRole('heading', { name: 'Remove source?' })).toBeInTheDocument();
  });

  it('renders mixed source types and lets the user add a note, URL, or public GitHub repo', async () => {
    const user = userEvent.setup();
    vi.mocked(apiRequest).mockImplementation((async (url: string, opts?: { method?: string; body?: unknown }) => {
      if (url === '/api/connections') {
        return { connections: [], github_app_configured: false, github_app_install_url: null };
      }
      if (url === '/api/spaces/space-1/sources' && opts?.method === 'POST') {
        return {
          id: 'src-new',
          space_id: 'space-1',
          kind: 'note',
          title: 'Architecture Note',
          config: { content: 'Use Redis queues.' },
          status: 'ready',
          item_count: 1,
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        };
      }
      if (url === '/api/spaces/space-1/sources/src-gh/sync' && opts?.method === 'POST') {
        return { id: 'src-gh', status: 'queued' };
      }
      return {};
    }) as typeof apiRequest);

    const existingSources: SpaceSource[] = [
      {
        id: 'src-file',
        space_id: 'space-1',
        kind: 'file',
        title: 'spec.pdf',
        config: { file_type: 'pdf', ocr_used: true, ocr_warnings: ['OCR page limit reached (25 pages)'] },
        status: 'ready',
        item_count: 1,
        created_at: '2026-12-01T00:00:00Z',
        updated_at: '2026-12-01T00:00:00Z',
      },
      {
        id: 'src-url',
        space_id: 'space-1',
        kind: 'url',
        title: 'API Docs',
        config: { url: 'https://docs.example.com', crawl_mode: 'docs_prefix' },
        status: 'syncing',
        item_count: 4,
        created_at: '2026-12-01T00:00:00Z',
        updated_at: '2026-12-01T00:00:00Z',
      },
      {
        id: 'src-gh',
        space_id: 'space-1',
        kind: 'github_repo',
        title: 'acme/aryama',
        config: { owner: 'acme', repo: 'aryama', branch: 'main' },
        status: 'ready',
        item_count: 42,
        created_at: '2026-12-01T00:00:00Z',
        updated_at: '2026-12-01T00:00:00Z',
      },
    ];

    renderSources(existingSources);

    expect(DOC_ACCEPT).toContain('.png');
    expect(DOC_ACCEPT).toContain('.jpg');
    expect(DOC_ACCEPT).toContain('.webp');
    expect(screen.getByText('spec.pdf')).toBeInTheDocument();
    expect(screen.getByText('OCR')).toBeInTheDocument();
    expect(screen.getByText('OCR page limit reached (25 pages)')).toBeInTheDocument();
    expect(screen.getByText('API Docs')).toBeInTheDocument();
    expect(screen.getByText('Syncing')).toBeInTheDocument();
    expect(screen.getByText('acme/aryama')).toBeInTheDocument();

    // Create a note
    await user.click(screen.getByRole('button', { name: /New note/i }));
    await user.type(screen.getByLabelText('Title'), 'Architecture Note');
    await user.type(screen.getByLabelText('Markdown content'), 'Use Redis queues.');
    await user.click(screen.getByRole('button', { name: 'Add note' }));

    await waitFor(() => {
      expect(apiRequest).toHaveBeenCalledWith('/api/spaces/space-1/sources', {
        method: 'POST',
        body: { kind: 'note', title: 'Architecture Note', content: 'Use Redis queues.' },
      });
    });

    // Trigger GitHub re-sync
    await user.click(screen.getByRole('button', { name: 'Re-sync acme/aryama' }));
    await waitFor(() => {
      expect(apiRequest).toHaveBeenCalledWith('/api/spaces/space-1/sources/src-gh/sync', {
        method: 'POST',
      });
    });
  });

  it('opens Add web URL modal with consistent header/footer, toggles crawl scope, and submits', async () => {
    const user = userEvent.setup();
    vi.mocked(apiRequest).mockResolvedValue({
      id: 'src-url-new',
      space_id: 'space-1',
      kind: 'url',
      title: 'API Guide',
      config: { url: 'https://docs.example.com/guide', crawl_mode: 'docs_prefix' },
      status: 'queued',
      item_count: 0,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    });

    renderSources([]);

    await user.click(screen.getByRole('button', { name: /Add URL/i }));
    expect(screen.getByRole('button', { name: 'Close Add web URL dialog' })).toBeInTheDocument();
    expect(screen.getByText('Indexes only this exact page.')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Docs prefix' }));
    expect(screen.getByText('Crawls linked pages under this URL path, up to 15 pages.')).toBeInTheDocument();

    await user.type(screen.getByLabelText('Page or docs URL'), 'https://docs.example.com/guide');
    await user.type(screen.getByLabelText('Label (optional)'), 'API Guide');
    const dialog = screen.getByRole('dialog', { name: 'Add web URL' });
    await user.click(within(dialog).getByRole('button', { name: 'Add URL' }));

    await waitFor(() => {
      expect(apiRequest).toHaveBeenCalledWith('/api/spaces/space-1/sources', {
        method: 'POST',
        body: {
          kind: 'url',
          url: 'https://docs.example.com/guide',
          title: 'API Guide',
          crawl_mode: 'docs_prefix',
        },
      });
    });
  });

  it('renders shared Textarea in Note modal and closes via DialogHeader', async () => {
    const user = userEvent.setup();
    renderSources([]);

    await user.click(screen.getByRole('button', { name: /New note/i }));
    const textarea = screen.getByLabelText('Markdown content');
    expect(textarea).toHaveClass('ui-input-field');
    expect(textarea).not.toHaveClass('workspace-input');

    await user.click(screen.getByRole('button', { name: 'Close New note dialog' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'New note' })).not.toBeInTheDocument();
    });
  });

  it('switches to Public repo URL in GitHub modal and submits options', async () => {
    const user = userEvent.setup();
    vi.mocked(apiRequest).mockImplementation((async (url: string, opts?: { method?: string }) => {
      if (url === '/api/connections') {
        return { connections: [], github_app_configured: false, github_app_install_url: null };
      }
      if (url === '/api/spaces/space-1/sources' && opts?.method === 'POST') {
        return {
          id: 'src-gh-new',
          space_id: 'space-1',
          kind: 'github_repo',
          title: 'acme/docs',
          config: {},
          status: 'queued',
          item_count: 0,
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        };
      }
      return {};
    }) as typeof apiRequest);

    renderSources([]);

    await user.click(screen.getByRole('button', { name: /Add GitHub repo/i }));
    expect(screen.getByRole('button', { name: 'Close Add GitHub repository dialog' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Use public repo URL' }));
    await user.type(screen.getByLabelText('Repository URL or owner/repo'), 'https://github.com/acme/docs');
    await user.type(screen.getByLabelText('Branch (optional)'), 'main');
    await user.type(screen.getByLabelText('Subfolder (optional)'), 'docs');
    await user.click(screen.getByRole('switch', { name: 'Index recent Issues' }));
    await user.click(screen.getByRole('button', { name: 'Add repository' }));

    await waitFor(() => {
      expect(apiRequest).toHaveBeenCalledWith('/api/spaces/space-1/sources', {
        method: 'POST',
        body: {
          kind: 'github_repo',
          url: 'https://github.com/acme/docs',
          branch: 'main',
          path_prefix: 'docs',
          include_issues: true,
          include_prs: false,
        },
      });
    });
  });

  it('keeps connected branches out of public repository submissions', async () => {
    const user = userEvent.setup();
    vi.mocked(apiRequest).mockImplementation((async (url: string) => {
      if (url === '/api/connections') return { connections: [{ id: 'c', provider: 'github' }] };
      if (url.endsWith('/repos')) return { repos: [
        { owner: 'org', repo: 'private', full_name: 'org/private', default_branch: 'internal' }
      ] };
      if (url.endsWith('/branches')) return { branches: [{ name: 'internal' }] };
      return {};
    }) as typeof apiRequest);
    renderSources([]);
    await user.click(screen.getByRole('button', { name: /Add GitHub repo/i }));
    await user.click(await screen.findByText('org/private'));
    await screen.findByText('internal');
    await user.click(screen.getByRole('button', { name: 'Public repo URL' }));
    expect(screen.getByLabelText('Branch (optional)')).toHaveValue('');
    await user.type(screen.getByLabelText('Repository URL or owner/repo'), 'org/public');
    await user.click(screen.getByRole('button', { name: 'Add repository' }));
    await waitFor(() => expect(apiRequest).toHaveBeenCalledWith('/api/spaces/space-1/sources', {
      method: 'POST', body: { kind: 'github_repo', url: 'org/public', include_issues: false, include_prs: false }
    }));
  });

  it('shows Manage / Install GitHub App CTA when connected account has zero granted repos', async () => {
    const user = userEvent.setup();
    vi.mocked(apiRequest).mockImplementation((async (url: string, opts?: { method?: string }) => {
      if (url === '/api/connections') {
        return { connections: [{ id: 'c1', provider: 'github' }], github_app_configured: true };
      }
      if (url === '/api/connections/github/repos') {
        return { connection_id: 'c1', account_login: 'octocat', repos: [] };
      }
      if (url === '/api/connections/github/start' && opts?.method === 'POST') {
        return { url: '', state: 's1' };
      }
      return {};
    }) as typeof apiRequest);

    renderSources([]);
    await user.click(screen.getByRole('button', { name: /Add GitHub repo/i }));
    expect(await screen.findByText('No repositories granted yet.')).toBeInTheDocument();
    const manageBtn = screen.getByRole('button', { name: 'Manage / Install GitHub App' });
    await user.click(manageBtn);
    await waitFor(() => {
      expect(apiRequest).toHaveBeenCalledWith('/api/connections/github/start', {
        method: 'POST',
        body: { return_to: '/s/space-1?tab=sources', mode: 'install' },
      });
    });
  });

  it('ignores a second drop while an upload batch is in progress and allows another after it finishes', async () => {
    let finishFirst!: () => void;
    const firstPending = new Promise<void>((resolve) => { finishFirst = resolve; });
    let callCount = 0;
    vi.mocked(uploadWithProgress).mockImplementation(async () => {
      callCount += 1;
      if (callCount === 1) {
        await firstPending;
      }
      return {};
    });

    renderSources([]);
    const dropTarget = screen.getByText('Drop files here, up to 10 at once');
    const first = new File(['one'], 'first.pdf', { type: 'application/pdf' });
    const second = new File(['two'], 'second.pdf', { type: 'application/pdf' });
    const third = new File(['three'], 'third.pdf', { type: 'application/pdf' });

    fireEvent.drop(dropTarget, { dataTransfer: { files: [first] } });
    expect(await screen.findByText('first.pdf')).toBeInTheDocument();
    await waitFor(() => expect(uploadWithProgress).toHaveBeenCalledTimes(1));

    // Second drop during an active batch is ignored without starting a concurrent upload.
    fireEvent.drop(dropTarget, { dataTransfer: { files: [second] } });
    expect(screen.queryByText('second.pdf')).not.toBeInTheDocument();
    expect(uploadWithProgress).toHaveBeenCalledTimes(1);

    finishFirst();
    expect(await screen.findByText('Added')).toBeInTheDocument();

    // Once the first batch finishes, a subsequent drop proceeds normally.
    fireEvent.drop(dropTarget, { dataTransfer: { files: [third] } });
    expect(await screen.findByText('third.pdf')).toBeInTheDocument();
    await waitFor(() => expect(uploadWithProgress).toHaveBeenCalledTimes(2));
  });
});
