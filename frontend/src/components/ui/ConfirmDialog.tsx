import { type ReactNode, useRef } from 'react';
import { Trash2 } from 'lucide-react';
import { Modal } from './Modal';
import { Button } from './Button';

export interface ConfirmDialogProps {
  open: boolean;
  title: string;
  subject?: string;
  description?: ReactNode;
  confirmLabel?: string;
  busy?: boolean;
  onConfirm: () => void;
  onClose: () => void;
}

/**
 * Confirmation for actions that can't be undone (deleting a Space or a file).
 * Things that can be restored use deleteWithUndo instead.
 */
export const ConfirmDialog = ({
  open,
  title,
  subject,
  description,
  confirmLabel = 'Delete',
  busy = false,
  onConfirm,
  onClose
}: ConfirmDialogProps) => {
  const cancelRef = useRef<HTMLButtonElement>(null);

  return (
    <Modal open={open} onClose={onClose} ariaLabel={title} initialFocusRef={cancelRef} className="ui-confirm max-w-sm">
      <header className="ui-confirm-header">
        <Trash2 aria-hidden="true" className="size-5 shrink-0 text-danger" />
        <h2>{title}</h2>
      </header>
      {subject && <p className="ui-confirm-subject">{subject}</p>}
      <p className="ui-confirm-copy">
        {description && <>{description} </>}This can’t be undone.
      </p>
      <div className="ui-confirm-actions">
        <Button ref={cancelRef} variant="outline" size="lg" onClick={onClose}>
          Cancel
        </Button>
        <Button variant="danger" size="lg" onClick={onConfirm} disabled={busy}>
          {busy ? 'Deleting…' : confirmLabel}
        </Button>
      </div>
    </Modal>
  );
};
