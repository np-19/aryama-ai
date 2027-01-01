import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { formatAge, formatModelLabel, initialsFor } from './format';

describe('formatAge', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 3, 12, 0, 0));
  });
  afterEach(() => vi.useRealTimers());

  const ago = (ms: number): string => new Date(Date.now() - ms).toISOString();

  it('gives a short age for tight rows', () => {
    expect(formatAge(ago(20 * 1000))).toBe('now');
    expect(formatAge(ago(5 * 60 * 1000))).toBe('5m');
    expect(formatAge(ago(2 * 3600 * 1000))).toBe('2h');
    expect(formatAge(ago(3 * 86400 * 1000))).toBe('3d');
  });

  it('falls back to a short date after a week, and to nothing for bad input', () => {
    expect(formatAge(new Date(2026, 10, 18).toISOString())).toMatch(/18/);
    expect(formatAge(null)).toBe('');
    expect(formatAge('not a date')).toBe('');
  });
});

describe('initialsFor', () => {
  it('derives two-letter initials from full or single names and falls back to email', () => {
    expect(initialsFor('Neelesh Parihar', 'neelesh@example.com')).toBe('NP');
    expect(initialsFor('Ada', 'ada@example.com')).toBe('AD');
    expect(initialsFor('', 'neelesh@example.com')).toBe('N');
    expect(initialsFor('neelesh@example.com')).toBe('N');
    expect(initialsFor('', '')).toBe('U');
  });
});

describe('formatModelLabel', () => {
  it('strips internal connected:<uuid>: and provider prefixes', () => {
    expect(formatModelLabel('connected:2ab13cd3-fc47-430e-99eb-dabe758625be:openai/gpt-6-luna')).toBe('GPT 6 LUNA');
    expect(formatModelLabel('connected:2ab13cd3-fc47-430e-99eb-dabe758625be:anthropic/claude-sonnet-4-5')).toBe('CLAUDE SONNET 4 5');
    expect(formatModelLabel('connected:2ab13cd3-fc47-430e-99eb-dabe758625be:gpt-4o')).toBe('GPT 4O');
  });

  it('prefers the provider catalog display name over the id', () => {
    expect(formatModelLabel('gemini-3.5-flash-lite', 'Gemini 3.5 Flash Lite')).toBe('Gemini 3.5 Flash Lite');
  });
});
