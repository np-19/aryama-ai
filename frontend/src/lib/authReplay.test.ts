import { afterEach, describe, expect, it, vi } from 'vitest';
import { apiRequest, getToken, setToken } from './api';
import { streamChatResponse } from './stream';

const request = (signal?: AbortSignal) => apiRequest('/api/files', { signal });
const stream = (signal?: AbortSignal) => streamChatResponse({ prompt: 'fixture', onEvent: vi.fn(), signal });
const response = (status: number) => new Response(null, { status });
const refreshResponse = () => Response.json({ access_token: 'updated' });

function watchUnauthorized() {
  const spy = vi.fn();
  window.addEventListener('bench:unauthorized', spy, { once: true });
  return { spy, remove: () => window.removeEventListener('bench:unauthorized', spy) };
}

afterEach(() => {
  setToken(null);
  vi.unstubAllGlobals();
});

describe.each([['fetch', request], ['SSE', stream]] as const)('%s auth replay', (_kind, send) => {
  it.each([403, 429, 503])('reports a replay %s while retaining the refreshed token', async (status) => {
    setToken('expired');
    const fetchMock = vi.fn().mockResolvedValueOnce(response(401))
      .mockResolvedValueOnce(refreshResponse()).mockResolvedValueOnce(response(status));
    vi.stubGlobal('fetch', fetchMock);
    const unauthorized = watchUnauthorized();
    try {
      await expect(send()).rejects.toMatchObject({ status });
      expect(getToken()).toBe('updated');
      expect(unauthorized.spy).not.toHaveBeenCalled();
      expect(fetchMock).toHaveBeenCalledTimes(3);
      expect(fetchMock.mock.calls[2][1].headers.Authorization).toBe('Bearer updated');
    } finally {
      unauthorized.remove();
    }
  });

  it('invalidates a replay 401 without a second refresh', async () => {
    setToken('expired');
    const fetchMock = vi.fn().mockResolvedValueOnce(response(401))
      .mockResolvedValueOnce(refreshResponse()).mockResolvedValueOnce(response(401));
    vi.stubGlobal('fetch', fetchMock);
    const unauthorized = watchUnauthorized();
    try {
      await expect(send()).rejects.toMatchObject({ status: 401 });
      expect(fetchMock).toHaveBeenCalledTimes(3);
      expect(unauthorized.spy).toHaveBeenCalledTimes(1);
      expect(getToken()).toBeNull();
    } finally {
      unauthorized.remove();
    }
  });

  it('propagates replay cancellation without clearing the token', async () => {
    setToken('expired');
    const abort = new DOMException('Cancelled', 'AbortError');
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(response(401))
      .mockResolvedValueOnce(refreshResponse()).mockRejectedValueOnce(abort));
    await expect(send(new AbortController().signal)).rejects.toBe(abort);
    expect(getToken()).toBe('updated');
  });
});

it.each([null, 'different-account'])('discards a pending refresh after a session change to %s', async (token) => {
  setToken('expired');
  let finishRefresh!: (value: Response) => void;
  const deferred = new Promise<Response>((resolve) => { finishRefresh = resolve; });
  const fetchMock = vi.fn().mockResolvedValueOnce(response(401)).mockReturnValueOnce(deferred);
  vi.stubGlobal('fetch', fetchMock);
  const pending = expect(request()).rejects.toMatchObject({ status: 401 });
  await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
  setToken(token);
  expect(fetchMock.mock.calls[1][1].signal.aborted).toBe(true);
  finishRefresh(refreshResponse());
  await pending;
  expect(getToken()).toBe(token);
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

it('shares one refresh between overlapping API requests', async () => {
  setToken('expired');
  const fetchMock = vi.fn((url: string, init: RequestInit) => {
    if (url.endsWith('/api/auth/refresh')) return Promise.resolve(refreshResponse());
    return Promise.resolve((init.headers as Record<string, string>).Authorization === 'Bearer expired'
      ? response(401)
      : Response.json({ ok: true }));
  });
  vi.stubGlobal('fetch', fetchMock);
  await expect(Promise.all([request(), request()])).resolves.toEqual([{ ok: true }, { ok: true }]);
  expect(fetchMock.mock.calls.filter(([url]) => url.endsWith('/api/auth/refresh'))).toHaveLength(1);
});
