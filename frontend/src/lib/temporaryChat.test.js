import { describe, expect, it } from 'vitest';
import { isTemporarySearch, withTemporary } from './temporaryChat';

describe('temporary chat URL', () => {
  it('reads the flag from the query string', () => {
    expect(isTemporarySearch('?temporary-chat=true')).toBe(true);
    expect(isTemporarySearch('?foo=1&temporary-chat=true')).toBe(true);
    expect(isTemporarySearch('?temporary-chat=false')).toBe(false);
    expect(isTemporarySearch('')).toBe(false);
  });

  it('builds paths with or without the flag', () => {
    expect(withTemporary('/', true)).toBe('/?temporary-chat=true');
    expect(withTemporary('/c/abc', true)).toBe('/c/abc?temporary-chat=true');
    expect(withTemporary('/s/x/chat', false)).toBe('/s/x/chat');
  });
});
