import { describe, expect, it } from 'vitest';
import { ApiError } from './api';
import { formatUserError, isAbortError, normalizeError } from './errors';

describe('errors utility', () => {
  it('detects AbortError instances', () => {
    const abortErr = new DOMException('Aborted', 'AbortError');
    expect(isAbortError(abortErr)).toBe(true);
    expect(isAbortError(new Error('Other'))).toBe(false);
    expect(isAbortError(null)).toBe(false);
  });

  it('normalizes network TypeErrors and ApiErrors', () => {
    const netErr = normalizeError(new TypeError('Failed to fetch'));
    expect(netErr.status).toBe(0);
    expect(netErr.code).toBe('network_error');
    expect(netErr.retryable).toBe(true);
    expect(netErr.message).toMatch(/Unable to reach the server/i);

    const apiErr = normalizeError(
      new ApiError('Rate limited', 429, null, { requestId: 'req-123', code: 'rate_limited', retryable: true })
    );
    expect(apiErr).toEqual({
      message: 'Rate limited',
      code: 'rate_limited',
      status: 429,
      retryable: true,
      requestId: 'req-123'
    });

    const conflictErr = normalizeError(new ApiError('Wait for the reply to finish.', 409, null));
    expect(conflictErr.retryable).toBe(true);
    expect(formatUserError(new Error('Something broke'))).toBe('Something broke');
  });
});
