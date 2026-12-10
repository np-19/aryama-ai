import { create } from 'zustand';
import { toast } from 'sonner';

const UNDO_MS = 5000;

/** Ids hidden from lists while their delete waits out the undo window. */
export const usePendingDeletes = create((set) => ({
  ids: new Set(),
  add: (id) => set((state) => ({ ids: new Set(state.ids).add(id) })),
  remove: (id) =>
    set((state) => {
      const ids = new Set(state.ids);
      ids.delete(id);
      return { ids };
    })
}));

/**
 * Hides the item at once and shows an Undo toast. The delete is only sent when
 * the toast closes without Undo. `commit` returns a promise (mutateAsync).
 */
export const deleteWithUndo = ({ id, message, commit, errorMessage = 'Could not delete.' }) => {
  const { add, remove } = usePendingDeletes.getState();
  add(id);
  let settled = false;

  const finish = (undo) => {
    if (settled) return;
    settled = true;
    if (undo) {
      remove(id);
      return;
    }
    Promise.resolve()
      .then(commit)
      .catch((error) => toast.error(error?.message || errorMessage))
      .finally(() => remove(id));
  };

  toast(message, {
    duration: UNDO_MS,
    action: { label: 'Undo', onClick: () => finish(true) },
    onAutoClose: () => finish(false),
    onDismiss: () => finish(false)
  });
};
