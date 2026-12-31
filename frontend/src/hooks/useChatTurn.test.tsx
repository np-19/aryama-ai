import { useChatStore } from '../store/useChatStore';
import type { RawHistoryMessage } from '../lib/messages';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { expect, it, vi } from 'vitest';
import { streamChatResponse } from '../lib/stream';
import { useChatTurn } from './useChatTurn';

vi.mock('../lib/stream', () => ({ streamChatResponse: vi.fn() }));

it('replays temporary mode and attachments after failure before session_init', async () => {
  const client = new QueryClient();
  const stream = vi.mocked(streamChatResponse);
  stream.mockImplementation(async ({ onEvent }) => {
    onEvent({ type: 'error', message: 'offline' });
    return { completed: false, error: 'offline' };
  });
  const { result } = renderHook(() => useChatTurn({
    authenticated: true, sessionId: null, activeSpaceId: null, history: undefined
  }), {
    wrapper: ({ children }) => (
      <MemoryRouter><QueryClientProvider client={client}>{children}</QueryClientProvider></MemoryRouter>
    )
  });
  const file = new File(['sample'], 'example.png', { type: 'image/png' });
  await act(async () => { result.current.handleSend('test', file, { temporaryMemory: true }); });
  expect(result.current.turnError).toBe('offline');
  await act(async () => { result.current.handleRetry(); });
  expect(stream).toHaveBeenCalledTimes(2);
  expect(stream.mock.calls[1][0]).toMatchObject({
    sessionId: null, temporaryMemory: true, prompt: 'test', attachments: [{ file, isImage: true }]
  });
});

it('reconciles the optimistic prompt and saves a completed reply once', async () => {
  const client = new QueryClient();
  vi.mocked(streamChatResponse).mockImplementationOnce(async ({ onEvent }) => {
    onEvent({ type: 'session_init', session_id: 'session', user_message_id: 'prompt' });
    onEvent({ type: 'init', model: 'chosen' });
    onEvent({ type: 'token', text: 'one' });
    onEvent({ type: 'token', text: ' two' });
    onEvent({ type: 'done', message_id: 'reply', duration_ms: 30 });
    return { completed: true, error: null };
  });
  const { result } = renderHook(() => useChatTurn({
    authenticated: true, sessionId: 'session', activeSpaceId: null, history: undefined
  }), {
    wrapper: ({ children }) => (
      <MemoryRouter><QueryClientProvider client={client}>{children}</QueryClientProvider></MemoryRouter>
    )
  });
  await act(async () => { result.current.handleSend('question'); });
  expect(result.current.messages).toMatchObject([
    { id: 'prompt', content: 'question' },
    { id: 'reply', content: 'one two', duration_ms: 30, model: 'chosen' }
  ]);
  expect(result.current.turnError).toBeNull();
});

it('keeps partial text through stale history and stops polling after confirmation', async () => {
  vi.useFakeTimers();
  const client = new QueryClient();
  const refresh = vi.spyOn(client, 'invalidateQueries');
  const prompt = { id: 'p', role: 'user', content: 'question' };
  const saved = { id: 'saved', role: 'model', content: 'partial', metadata: { stop_reason: 'stopped' } };
  vi.mocked(streamChatResponse).mockImplementationOnce(async ({ onEvent }) => {
    onEvent({ type: 'session_init', session_id: 'chat', user_message_id: 'p' });
    onEvent({ type: 'token', text: 'partial' });
    useChatStore.getState().abortStream();
    return { completed: false, error: null };
  });
  const { result, rerender, unmount } = renderHook(
    (history: RawHistoryMessage[]) => useChatTurn({ sessionId: 'chat', activeSpaceId: null, authenticated: true, history }),
    { initialProps: [] as RawHistoryMessage[], wrapper: ({ children }) => (
      <MemoryRouter><QueryClientProvider client={client}>{children}</QueryClientProvider></MemoryRouter>
    ) }
  );
  try {
    await act(async () => { result.current.handleSend('question'); });
    refresh.mockClear();
    await act(async () => { await vi.advanceTimersByTimeAsync(500); });
    rerender([prompt]);
    expect(result.current.messages.at(-1)?.content).toBe('partial');
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(refresh).toHaveBeenCalledTimes(2);
    rerender([prompt, saved]);
    expect(result.current.messages.map(m => m.id)).toEqual(['p', 'saved']);
    await act(async () => { await vi.advanceTimersByTimeAsync(10000); });
    expect(refresh).toHaveBeenCalledTimes(2);
  } finally {
    unmount();
    vi.useRealTimers();
  }
});
