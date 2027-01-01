import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { toast } from 'sonner';
import { ChatComposer } from './ChatComposer';
import { MAX_CHAT_FILE_BYTES, MAX_CHAT_IMAGE_BYTES } from '../../lib/constants';
import { useAuthStore } from '../../store/useAuthStore';
import { useChatStore } from '../../store/useChatStore';

vi.mock('../../hooks/useComposerModel', () => ({
  useComposerModel: () => ({
    query: { data: [], isLoading: false, isError: false, refetch: vi.fn() },
    activeModel: { id: 'gemini-test', name: 'Gemini Test', supports_vision: true },
    unavailable: false,
    selectedModelId: 'gemini-test',
    thinkingMode: 'balanced',
    selectModel: vi.fn(),
    selectThinking: vi.fn(),
  }),
}));

vi.mock('../../hooks/useFiles', () => ({
  useUserFiles: () => ({
    data: { items: [], total: 0, has_more: false },
    isPending: false,
    isError: false,
    refetch: vi.fn(),
  }),
  useInfiniteUserFiles: () => ({
    data: { pages: [{ items: [], total: 0, has_more: false }] },
    isPending: false,
    isError: false,
    hasNextPage: false,
    isFetchingNextPage: false,
    fetchNextPage: vi.fn(),
    refetch: vi.fn(),
  }),
  flattenUserFilePages: () => ({ items: [], total: 0, summary: undefined }),
}));

vi.mock('sonner', () => ({
  toast: {
    error: vi.fn(),
    info: vi.fn(),
    success: vi.fn(),
  },
}));

const renderComposer = () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <ChatComposer onSend={() => true} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
};

describe('ChatComposer attachments', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useChatStore.setState({ prompt: '', attachments: [], isStreaming: false });
  });

  it('shows disabled attach button for guests and shows sign-in toast on click and drop', () => {
    useAuthStore.setState({ status: 'guest', token: null, user: null });
    renderComposer();

    const attachButton = screen.getByRole('button', { name: 'Attach files' });
    expect(attachButton).toHaveAttribute('aria-disabled', 'true');
    expect(screen.queryByRole('button', { name: 'Attach from My Files' })).not.toBeInTheDocument();

    fireEvent.click(attachButton);
    expect(toast.error).toHaveBeenCalledWith(
      'Sign in to attach files or images.',
      expect.objectContaining({ action: expect.objectContaining({ label: 'Sign in' }) }),
    );

    vi.mocked(toast.error).mockClear();
    const file = new File(['hello'], 'notes.txt', { type: 'text/plain' });
    fireEvent.drop(screen.getByRole('form', { name: 'Message composer' }), {
      dataTransfer: { files: [file] },
    });

    expect(toast.error).toHaveBeenCalledWith(
      'Sign in to attach files or images.',
      expect.objectContaining({ action: expect.objectContaining({ label: 'Sign in' }) }),
    );
  });

  it('enforces 20 MB image limit and 50 MB file limit for signed-in users', async () => {
    useAuthStore.setState({ status: 'authenticated', token: 'tok', user: { id: 'u1', email: 'u1@aryama.ai' } });
    renderComposer();

    const form = screen.getByRole('form', { name: 'Message composer' });
    const bigImg = new File(['x'], 'huge.png', { type: 'image/png' });
    Object.defineProperty(bigImg, 'size', { value: MAX_CHAT_IMAGE_BYTES + 1 });
    const bigDoc = new File(['x'], 'huge.pdf', { type: 'application/pdf' });
    Object.defineProperty(bigDoc, 'size', { value: MAX_CHAT_FILE_BYTES + 1 });
    const okDoc = new File(['ok'], 'ok.pdf', { type: 'application/pdf' });
    Object.defineProperty(okDoc, 'size', { value: 25 * 1024 * 1024 });

    fireEvent.drop(form, { dataTransfer: { files: [bigImg, bigDoc, okDoc] } });

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith('huge.png is over the 20 MB limit.');
      expect(toast.error).toHaveBeenCalledWith('huge.pdf is over the 50 MB limit.');
      expect(screen.getByText('ok.pdf')).toBeInTheDocument();
    });
  });

  it('opens an attach menu from the single paperclip button with device upload and My Files options', async () => {
    const user = userEvent.setup();
    useAuthStore.setState({ status: 'authenticated', token: 'tok', user: { id: 'u1', email: 'u1@aryama.ai' } });
    renderComposer();

    const attachBtn = screen.getByRole('button', { name: 'Attach files' });
    expect(screen.queryByRole('button', { name: 'Attach from My Files' })).not.toBeInTheDocument();

    await user.click(attachBtn);
    expect(await screen.findByRole('menu', { name: 'Attach options' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Upload from device' })).toBeInTheDocument();
    const myFilesItem = screen.getByRole('menuitem', { name: 'Choose from My Files' });
    expect(myFilesItem).toBeInTheDocument();

    await user.click(myFilesItem);
    expect(await screen.findByRole('dialog', { name: 'Attach from My Files' })).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.queryByRole('menu', { name: 'Attach options' })).not.toBeInTheDocument();
    });
  });
});
