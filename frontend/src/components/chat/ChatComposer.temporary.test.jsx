import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ChatComposer } from './ChatComposer';
import { useAuthStore } from '../../store/useAuthStore';
import { useChatStore } from '../../store/useChatStore';

const Where = () => {
  const { pathname, search } = useLocation();
  return <span data-testid="where">{pathname + search}</span>;
};

const renderAt = (path, props = {}) =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route
            path="/c/:sessionId"
            element={
              <>
                <ChatComposer onSend={() => true} {...props} />
                <Where />
              </>
            }
          />
          <Route path="/" element={<ChatComposer onSend={() => true} isEmpty {...props} />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  );

describe('ChatComposer in a temporary chat', () => {
  beforeEach(() => {
    useAuthStore.setState({ token: 'tok', user: { email: 'a@b.c' }, status: 'authenticated' });
    useChatStore.setState({ isTemporaryChat: true, isStreaming: false, prompt: '' });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    useChatStore.setState({ isTemporaryChat: false });
  });

  it('saves the chat and drops the temporary flag from the URL', async () => {
    const json = (body) =>
      new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async (url) =>
        String(url).includes('/save') ? json({ id: 'abc', saved: true, memory_jobs: 2 }) : json([])
      );
    const user = userEvent.setup();
    renderAt('/c/abc?temporary-chat=true');

    expect(screen.getByText(/Temporary chat · not in your history/i)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Save chat' }));

    const saveCall = fetchMock.mock.calls.find(([url]) => String(url).includes('/save'));
    expect(saveCall[0]).toMatch(/\/api\/chat\/sessions\/abc\/save$/);
    expect(saveCall[1].method).toBe('POST');
    await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent(/^\/c\/abc$/));
  });

  it('offers no save before the first message', () => {
    renderAt('/?temporary-chat=true');
    expect(screen.queryByRole('button', { name: 'Save chat' })).not.toBeInTheDocument();
  });
});
