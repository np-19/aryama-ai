import type { QueryClient } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';
import { writeTurnToCache, type TurnCacheMessageInput } from './sessionCache';

interface CachedSessionState {
  session: { id: string; title: string };
  messages: Array<{ id: string; role: string; content: string }>;
}

const makeQueryClient = () => {
  const store: { data: CachedSessionState | undefined } = { data: undefined };
  return {
    store,
    client: {
      setQueryData: (_key: unknown, updater: (old: CachedSessionState | undefined) => CachedSessionState) => {
        store.data = updater(store.data);
      }
    } as unknown as QueryClient
  };
};

const turn = (overrides: Partial<TurnCacheMessageInput> = {}): TurnCacheMessageInput => ({
  id: 'model-1',
  content: 'Answer',
  tools: [],
  images: [],
  model: 'gemini-2.5-flash',
  createdAt: '2026-01-01T00:00:00.000Z',
  ...overrides
});

describe('writeTurnToCache', () => {
  it('appends the user and model messages to an empty cache', () => {
    const { client, store } = makeQueryClient();

    writeTurnToCache({
      queryClient: client,
      sessionId: 's1',
      newMsg: turn(),
      text: 'Question',
      userMsgId: 'user-1',
      snapshot: {}
    });

    expect(store.data!.messages).toHaveLength(2);
    expect(store.data!.messages[0]).toMatchObject({ id: 'user-1', role: 'user', content: 'Question' });
    expect(store.data!.messages[1]).toMatchObject({ id: 'model-1', role: 'model', content: 'Answer' });
    expect(store.data!.session).toMatchObject({ id: 's1', title: 'Question' });
  });

  it('truncates the transcript before the edited message', () => {
    const { client, store } = makeQueryClient();
    store.data = {
      session: { id: 's1', title: 'Chat' },
      messages: [
        { id: 'u1', role: 'user', content: 'one' },
        { id: 'm1', role: 'model', content: 'two' },
        { id: 'u2', role: 'user', content: 'three' },
        { id: 'm2', role: 'model', content: 'four' }
      ]
    };

    writeTurnToCache({
      queryClient: client,
      sessionId: 's1',
      newMsg: turn({ id: 'm3', content: 'new answer' }),
      text: 'edited',
      userMsgId: 'u3',
      truncateFromMessageId: 'u2',
      snapshot: {}
    });

    expect(store.data!.messages.map((message) => message.id)).toEqual([
      'u1',
      'm1',
      'u3',
      'm3'
    ]);
  });

  it('skips the user message when regenerating', () => {
    const { client, store } = makeQueryClient();
    store.data = {
      session: { id: 's1', title: 'Chat' },
      messages: [{ id: 'u1', role: 'user', content: 'one' }]
    };

    writeTurnToCache({
      queryClient: client,
      sessionId: 's1',
      newMsg: turn({ id: 'm2' }),
      text: 'one',
      userMsgId: 'u1',
      skipSaveUserMessage: true,
      snapshot: {}
    });

    expect(store.data!.messages).toHaveLength(2);
    expect(store.data!.messages[1]).toMatchObject({ id: 'm2', role: 'model' });
  });

  it('applies a generated title when provided', () => {
    const { client, store } = makeQueryClient();
    store.data = {
      session: { id: 's1', title: 'raw prompt words' },
      messages: []
    };

    writeTurnToCache({
      queryClient: client,
      sessionId: 's1',
      newMsg: turn(),
      text: 'raw prompt words',
      userMsgId: 'user-1',
      snapshot: {},
      title: 'Clean Generated Title'
    });

    expect(store.data!.session).toMatchObject({ id: 's1', title: 'Clean Generated Title' });
  });
});
