import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const toastCalls = [];
vi.mock('sonner', () => {
  const toast = vi.fn((message, options) => toastCalls.push({ message, options }));
  toast.error = vi.fn();
  return { toast };
});

const { deleteWithUndo, usePendingDeletes } = await import('./deleteWithUndo');
const { toast } = await import('sonner');

const lastOptions = () => toastCalls[toastCalls.length - 1].options;
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('deleteWithUndo', () => {
  beforeEach(() => {
    toastCalls.length = 0;
    usePendingDeletes.setState({ ids: new Set() });
  });
  afterEach(() => vi.clearAllMocks());

  it('hides the item at once and offers Undo', () => {
    deleteWithUndo({ id: 'a', message: 'Chat deleted.', commit: vi.fn() });
    expect(usePendingDeletes.getState().ids.has('a')).toBe(true);
    expect(toastCalls[0].message).toBe('Chat deleted.');
    expect(lastOptions().action.label).toBe('Undo');
  });

  it('Undo restores the item and never sends the delete', async () => {
    const commit = vi.fn();
    deleteWithUndo({ id: 'a', message: 'x', commit });
    lastOptions().action.onClick();
    lastOptions().onDismiss(); // sonner dismisses the toast after the action
    await flush();
    expect(commit).not.toHaveBeenCalled();
    expect(usePendingDeletes.getState().ids.has('a')).toBe(false);
  });

  it('sends the delete once when the toast closes', async () => {
    const commit = vi.fn().mockResolvedValue(undefined);
    deleteWithUndo({ id: 'a', message: 'x', commit });
    lastOptions().onAutoClose();
    lastOptions().onDismiss();
    await flush();
    expect(commit).toHaveBeenCalledTimes(1);
    expect(usePendingDeletes.getState().ids.has('a')).toBe(false);
  });

  it('shows the item again and an error when the delete fails', async () => {
    const commit = vi.fn().mockRejectedValue(new Error('Server down'));
    deleteWithUndo({ id: 'a', message: 'x', commit });
    lastOptions().onAutoClose();
    await flush();
    await flush();
    expect(toast.error).toHaveBeenCalledWith('Server down');
    expect(usePendingDeletes.getState().ids.has('a')).toBe(false);
  });
});
