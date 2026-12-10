import { Modal } from './Modal';
import { Button } from './Button';

/**
 * Confirmation for actions that can't be undone (deleting a Space or a file).
 * Things that can be restored use deleteWithUndo instead.
 */
export const ConfirmDialog = ({
  open,
  title,
  description,
  confirmLabel = 'Delete',
  busy = false,
  onConfirm,
  onClose
}) => (
  <Modal open={open} onClose={onClose} ariaLabel={title} className="max-w-sm p-5">
    <p className="label">Can't be undone</p>
    <h3 className="mt-2 text-title font-semibold text-ink">{title}</h3>
    {description ? (
      <p className="mt-1.5 text-small leading-5 text-muted">{description}</p>
    ) : null}
    <div className="mt-5 flex justify-end gap-2">
      <Button variant="ghost" size="sm" onClick={onClose}>
        Cancel
      </Button>
      <Button variant="danger" size="sm" onClick={onConfirm} disabled={busy}>
        {busy ? 'Deleting…' : confirmLabel}
      </Button>
    </div>
  </Modal>
);
