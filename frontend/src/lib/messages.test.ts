import { describe, expect, it } from 'vitest';
import { normalizeHistory, normalizeTool } from './messages';

describe('normalizeTool', () => {
  it('normalizes tool names, statuses, and durations', () => {
    const tool = normalizeTool(
      {
        id: 't1',
        tool: 'web_search',
        status: 'success',
        result: [{ engine: 'google' }],
        args: { q: 'bench' },
        duration_ms: 42
      },
      0
    );

    expect(tool).toMatchObject({
      id: 't1',
      name: 'web_search',
      engine: 'google',
      status: 'completed',
      duration_ms: 42
    });
    expect(tool.args).toEqual({ q: 'bench' });
  });

  it('marks error tools as failed', () => {
    expect(normalizeTool({ name: 'code', status: 'error' }, 1).status).toBe('failed');
  });
});

describe('normalizeHistory', () => {
  it('pairs each user message with the following model turn', () => {
    const messages = [
      {
        id: 'u1',
        role: 'user',
        content: 'Hello',
        metadata: { display_content: 'Hello there', attachments: [{ filename: 'a.pdf' }] }
      },
      {
        id: 'm1',
        role: 'model',
        content: 'Hi!',
        metadata: { model: 'gemini-2.5-flash', tools: [{ tool: 'clock', status: 'success' }] }
      }
    ];

    const result = normalizeHistory(messages);

    expect(result).toHaveLength(2);
    expect(result[0]).toMatchObject({ id: 'u1', role: 'user', content: 'Hello there' });
    expect(result[0].attachments).toHaveLength(1);
    expect(result[1]).toMatchObject({ id: 'm1', role: 'model', content: 'Hi!' });
    expect(result[1].tools[0]).toMatchObject({ name: 'clock', status: 'completed' });
    expect(result[1].model).toBe('gemini-2.5-flash');
  });

  it('keeps orphan model messages instead of dropping them', () => {
    const result = normalizeHistory([
      { id: 'm0', role: 'assistant', content: 'Standalone answer', metadata: {} }
    ]);

    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({ id: 'm0', role: 'model', content: 'Standalone answer' });
  });

  it('removes echoed tool history from saved replies and keeps their tool records', () => {
    const echo = '<tool_history>[t4.1 search_web() → 5 results]</tool_history>';
    const result = normalizeHistory([
      { role: 'assistant', content: 'Earlier answer.<tool_history>unfinished' },
      { role: 'user', content: 'Full scorecard' },
      {
        role: 'model',
        content: echo + 'Here is the score: 118.',
        meta: { tools: [{ name: 'search_web' }] }
      }
    ]);

    expect(result.map((message) => message.content)).toEqual([
      'Earlier answer.',
      'Full scorecard',
      'Here is the score: 118.'
    ]);
    expect(result[2].tools[0].name).toBe('search_web');
  });
});
