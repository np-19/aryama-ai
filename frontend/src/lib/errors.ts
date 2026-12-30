export interface NormalizedError {
  message: string;
  code: string | null;
  status: number | null;
  retryable: boolean;
  requestId: string | null;
}

interface ErrorLike {
  name?: unknown;
  message?: unknown;
  status?: unknown;
  code?: unknown;
  retryable?: unknown;
  requestId?: unknown;
  request_id?: unknown;
}

export function isAbortError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const err = error as ErrorLike;
  return err.name === 'AbortError'
    || (typeof DOMException !== 'undefined' && error instanceof DOMException && error.name === 'AbortError');
}

function isNetworkFailure(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const err = error as ErrorLike;
  if (err.status === 0) return true;
  return err.name === 'TypeError' && typeof err.message === 'string'
    && /failed to fetch|networkerror|network request failed|load failed/i.test(err.message);
}

export function normalizeError(
  error: unknown,
  fallback = 'Something went wrong. Please try again.'
): NormalizedError {
  if (isNetworkFailure(error)) {
    const err = error as ErrorLike;
    return {
      message: 'Unable to reach the server. Check your connection and try again.',
      code: typeof err.code === 'string' ? err.code : 'network_error',
      status: typeof err.status === 'number' ? err.status : 0,
      retryable: true,
      requestId: typeof err.requestId === 'string' ? err.requestId : null
    };
  }
  if (typeof error === 'string' && error.trim()) {
    return { message: error.trim(), code: null, status: null, retryable: true, requestId: null };
  }
  if (error && typeof error === 'object') {
    const err = error as ErrorLike;
    const status = typeof err.status === 'number' ? err.status : null;
    const code = typeof err.code === 'string' && err.code ? err.code : null;
    const requestId = typeof err.requestId === 'string' && err.requestId
      ? err.requestId
      : typeof err.request_id === 'string' && err.request_id ? err.request_id : null;
    const retryable = typeof err.retryable === 'boolean'
      ? err.retryable
      : status === null || status === 0 || status === 408 || status === 409 || status === 429 || status >= 500;
    const message = typeof err.message === 'string' && err.message.trim() ? err.message.trim() : fallback;
    return { message, code, status, retryable, requestId };
  }
  return { message: fallback, code: null, status: null, retryable: true, requestId: null };
}

export function formatUserError(
  error: unknown,
  fallback = 'Something went wrong. Please try again.'
): string {
  return normalizeError(error, fallback).message;
}
