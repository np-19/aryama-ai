import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CreateSpaceModal } from './CreateSpaceModal';
import { EditSpaceModal } from './EditSpaceModal';
import { apiRequest } from '../../lib/api';
import { useAuthStore } from '../../store/useAuthStore';
import type { Space } from '../../types/api';

vi.mock('../../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/api')>();
  return {
    ...actual,
    apiRequest: vi.fn(),
  };
});

const renderWithClient = (ui: React.ReactNode) => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
};

describe('CreateSpaceModal', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useAuthStore.setState({
      status: 'authenticated',
      token: 'tok',
      user: { id: 'u1', email: 'test@aryama.ai' },
    });
  });

  it('renders DialogHeader and workspace-dialog-footer and creates a Space', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const onCreated = vi.fn();
    const created: Space = {
      id: 'space-new',
      name: 'Thesis research',
      icon: 'folder',
      description: 'Notes and papers',
      system_instruction: '**Be concise**',
    };
    vi.mocked(apiRequest).mockResolvedValue(created);

    renderWithClient(<CreateSpaceModal open onClose={onClose} onCreated={onCreated} />);

    expect(screen.getByRole('button', { name: 'Close new Space dialog' })).toBeInTheDocument();
    const dialog = screen.getByRole('dialog', { name: 'Create Space' });
    expect(dialog).toHaveClass('workspace-form-dialog');
    expect(dialog.querySelector('footer.workspace-dialog-footer')).toBeInTheDocument();
    expect(dialog.querySelectorAll('.settings-rows').length).toBe(2);
    expect(screen.getByText('Name')).toHaveClass('workspace-field-label');
    expect(screen.getByText('Name')).not.toHaveClass('label');

    await user.type(screen.getByLabelText('Name'), 'Thesis research');
    await user.type(screen.getByLabelText('Description (optional)'), 'Notes and papers');
    expect(screen.getByRole('button', { name: 'Preview', pressed: true })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Instructions preview' })).toHaveTextContent('No instructions yet.');
    await user.click(screen.getByRole('button', { name: 'Edit' }));
    await user.type(screen.getByRole('textbox', { name: 'Instructions (optional)' }), '**Be concise**');
    await user.click(screen.getByRole('button', { name: 'Preview' }));
    expect(screen.getByText('Be concise').tagName).toBe('STRONG');
    await user.click(screen.getByRole('button', { name: 'Create Space' }));

    await waitFor(() => {
      expect(apiRequest).toHaveBeenCalledWith('/api/spaces', {
        method: 'POST',
        body: {
          name: 'Thesis research',
          icon: 'folder',
          description: 'Notes and papers',
          system_instruction: '**Be concise**',
        },
      });
    });
    expect(onClose).toHaveBeenCalled();
    expect(onCreated).toHaveBeenCalledWith(created);
  });
});

describe('EditSpaceModal', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useAuthStore.setState({
      status: 'authenticated',
      token: 'tok',
      user: { id: 'u1', email: 'test@aryama.ai' },
    });
  });

  it('previews saved Markdown by default and preserves edits across view changes', async () => {
    const user = userEvent.setup();
    const saved = '## Response format\n\n- Use **short** paragraphs.\n- Cite sources.';
    const draft = `${saved}\n- Include examples.`;
    const space: Space = { id: 'space-1', name: 'Research', system_instruction: saved };
    vi.mocked(apiRequest).mockImplementation((async (url: string) => (
      url === '/api/chat/models' ? [] : { ...space, system_instruction: draft }
    )) as typeof apiRequest);

    renderWithClient(
      <EditSpaceModal open space={space} onClose={vi.fn()} onDelete={vi.fn()} initialTab="instructions" />,
    );

    expect(screen.getByRole('button', { name: 'Preview', pressed: true })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Response format' })).toBeInTheDocument();
    expect(screen.getAllByRole('listitem')).toHaveLength(2);
    expect(screen.queryByRole('textbox', { name: 'Instructions' })).not.toBeInTheDocument();

    const edit = screen.getByRole('button', { name: 'Edit' });
    const preview = screen.getByRole('button', { name: 'Preview' });
    await user.click(edit);
    const textbox = screen.getByRole('textbox', { name: 'Instructions' });
    expect(textbox).toHaveValue(saved);
    await user.type(textbox, '\n- Include examples.');
    await user.click(preview);
    expect(screen.getByText('Include examples.', { selector: 'li' })).toBeInTheDocument();
    await user.click(edit);
    expect(screen.getByRole('textbox', { name: 'Instructions' })).toHaveValue(draft);
    await user.click(preview);
    await user.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(apiRequest).toHaveBeenCalledWith('/api/spaces/space-1', {
      method: 'PATCH',
      body: expect.objectContaining({ system_instruction: draft }),
    }));
  });

  it('renders settings-rows sections and submits updates', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const onDelete = vi.fn();
    const space: Space = {
      id: 'space-1',
      name: 'Cmake',
      icon: 'code',
      description: 'Learn Cmake',
      system_instruction: '',
      always_search_kb: true,
      strict_kb_only: false,
    };

    vi.mocked(apiRequest).mockImplementation((async (url: string, opts?: { method?: string }) => {
      if (url === '/api/chat/models') return [];
      if (url === '/api/spaces/space-1' && opts?.method === 'PATCH') {
        return { ...space, name: 'CMake Build' };
      }
      return {};
    }) as typeof apiRequest);

    renderWithClient(
      <EditSpaceModal open space={space} onClose={onClose} onDelete={onDelete} />,
    );

    const dialog = screen.getByRole('dialog', { name: 'Project settings' });
    expect(dialog.querySelectorAll('.settings-rows').length).toBeGreaterThanOrEqual(3);
    expect(screen.getByRole('heading', { name: 'Details' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Model & files' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Danger zone' })).toBeInTheDocument();

    const nameInput = screen.getByLabelText('Name');
    await user.clear(nameInput);
    await user.type(nameInput, 'CMake Build');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => {
      expect(apiRequest).toHaveBeenCalledWith('/api/spaces/space-1', {
        method: 'PATCH',
        body: {
          name: 'CMake Build',
          description: 'Learn Cmake',
          system_instruction: '',
          always_search_kb: true,
          strict_kb_only: false,
        },
      });
    });
    expect(onClose).toHaveBeenCalled();
  });
});
