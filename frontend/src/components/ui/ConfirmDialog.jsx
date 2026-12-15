import { Trash2 } from 'lucide-react';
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
  <Modal open={open} onClose={onClose} ariaLabel={title} className="max-w-sm">
    <header className="workspace-dialog-header py-2">
      <Trash2 aria-hidden="true" className="size-4 shrink-0 text-danger" />
      <h2 className="break-words">{title}</h2>
    </header>
    <p className="px-4 py-4 text-body text-muted">
      {description && <>{description} </>}This can’t be undone.
    </p>
    <div className="workspace-dialog-footer justify-end!">
      <Button variant="outline" size="lg" onClick={onClose}>
        Cancel
      </Button>
      <Button variant="danger" size="lg" onClick={onConfirm} disabled={busy}>
        {busy ? 'Deleting…' : confirmLabel}
      </Button>
    </div>
  </Modal>
);
