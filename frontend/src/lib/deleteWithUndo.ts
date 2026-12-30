import { create } from 'zustand';
import { toast } from 'sonner';

const UNDO_MS = 5000;

interface PendingCommit {
  commit: () => void;
  cancel: () => void;
}

/** Active pending delete commit callbacks so page unload flushes them instead of dropping them. */
const pendingCommits = new Map<string, PendingCommit>();

const flushPendingDeletes = (): void => {
  for (const entry of Array.from(pendingCommits.values())) {
    entry.commit();
  }
};

if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', flushPendingDeletes);
}

export interface PendingDeletesState {
  ids: Set<string>;
  add: (id: string) => void;
  remove: (id: string) => void;
}

/** Ids hidden from lists while their delete waits out the undo window. */
export const usePendingDeletes = create<PendingDeletesState>((set) => ({
  ids: new Set<string>(),
  add: (id) => set((state) => ({ ids: new Set(state.ids).add(id) })),
  remove: (id) =>
    set((state) => {
      const ids = new Set(state.ids);
      ids.delete(id);
      return { ids };
    })
}));

export interface DeleteWithUndoOptions {
  id: string;
  message: string;
  commit: () => Promise<unknown> | unknown;
  onUndo?: () => void;
  errorMessage?: string;
}

/**
 * Hides the item at once and shows an Undo toast. The delete is sent when
 * the toast closes without Undo, or immediately if the page unloads first.
 * `commit` returns a promise (mutateAsync).
 */
export const deleteWithUndo = ({
  id,
  message,
  commit,
  onUndo,
  errorMessage = 'Could not delete.'
}: DeleteWithUndoOptions): void => {
  const previous = pendingCommits.get(id);
  if (previous) {
    previous.cancel();
    pendingCommits.delete(id);
  }
  const { add, remove } = usePendingDeletes.getState();
  add(id);
  let settled = false;

  const finish = (undo: boolean): void => {
    if (settled) return;
    settled = true;
    pendingCommits.delete(id);
    if (undo) {
      remove(id);
      onUndo?.();
      return;
    }
    Promise.resolve()
      .then(commit)
      .catch((error: unknown) => {
        const msg = error instanceof Error ? error.message : undefined;
        toast.error(msg || errorMessage);
      })
      .finally(() => remove(id));
  };

  pendingCommits.set(id, {
    commit: () => finish(false),
    cancel: () => {
      settled = true;
    }
  });

  toast(message, {
    duration: UNDO_MS,
    action: { label: 'Undo', onClick: () => finish(true) },
    onAutoClose: () => finish(false),
    onDismiss: () => finish(false)
  });
};
