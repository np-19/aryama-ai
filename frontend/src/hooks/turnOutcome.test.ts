import { describe, expect, it } from 'vitest';
import { resolveTurnOutcome } from './turnOutcome';
import { normalizeAttachments } from './turnRequest';
import type { TurnSnapshot } from '../store/useChatStore';
import type { NormalizedHistoryMessage } from '../lib/messages';

const snapshot: TurnSnapshot = {
  content: '', tools: [], images: [], memoriesUsed: [], usage: null, reasoning: null, reasoningDurationMs: null
};
const earlier: NormalizedHistoryMessage[] = [
  { id: 'old', role: 'model', content: 'saved', tools: [], images: [], createdAt: null }
];
const initial = { snapshot, options: {}, completed: false, aborted: false, messageId: null };

describe('turn outcomes', () => {
  it('restores a regeneration until its new server id arrives', () => {
    const state = {
      ...initial, snapshot: { ...snapshot, content: 'new' }, completed: true,
      options: { earlier, skipSaveUserMessage: true }
    };
    expect(resolveTurnOutcome(state)).toEqual({ kind: 'restore', messages: earlier, saveFailed: true });
    expect(resolveTurnOutcome({ ...state, messageId: 'saved-id' }).kind).toBe('completed');
  });

  it('retains partial text when stopped and removes an empty prompt', () => {
    const stopped = { ...initial, aborted: true };
    expect(resolveTurnOutcome(stopped).kind).toBe('cancelled');
    expect(resolveTurnOutcome({ ...stopped, snapshot: { ...snapshot, content: 'partial' } }).kind).toBe('stopped');
    expect(resolveTurnOutcome({ ...stopped, options: { earlier } }).kind).toBe('restore');
  });

  it('distinguishes a failed send, unanswered regeneration and image response', () => {
    expect(resolveTurnOutcome(initial).kind).toBe('failed');
    expect(resolveTurnOutcome({ ...initial, options: { skipSaveUserMessage: true } }).kind).toBe('unanswered');
    expect(resolveTurnOutcome({ ...initial, completed: true, snapshot: { ...snapshot, images: ['url'] } }).kind)
      .toBe('completed');
  });

  it('normalizes explicit image flags, display names, and zero-byte sizes once', () => {
    const file = new File(['x'], 'a.png', { type: 'image/png' });
    expect(normalizeAttachments([{ file, name: 'override', size: 0, is_image: false }, file]))
      .toMatchObject([{ name: 'override', size: 0, isImage: false }, { name: 'a.png', size: 1, isImage: true }]);
  });
});
