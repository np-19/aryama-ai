import { useId, useRef, useState, type FormEvent } from 'react';
import { toast } from 'sonner';
import { useRenameSession } from '../../hooks/useSessions';
import { Button } from '../ui/Button';
import { FieldLabel, Input } from '../ui/Field';
import { Modal } from '../ui/Modal';

export interface EditChatTitleDialogProps {
  chat: { id: string; title?: string | null };
  open: boolean;
  onClose: () => void;
}

export const EditChatTitleDialog = ({ chat, open, onClose }: EditChatTitleDialogProps) => {
  const inputId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const rename = useRenameSession();
  const [title, setTitle] = useState(chat.title || '');
  const [wasOpen, setWasOpen] = useState(open);

  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) setTitle(chat.title || '');
  }

  const close = () => { if (!rename.isPending) onClose(); };

  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const value = title.trim();
    if (!value || rename.isPending) return;

    try {
      if (value !== chat.title) await rename.mutateAsync({ sessionId: chat.id, title: value });
      onClose();
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Could not rename the chat.';
      toast.error(message || 'Could not rename the chat.');
    }
  };

  return (
    <Modal open={open} onClose={close} initialFocusRef={inputRef} ariaLabel="Edit chat title" className="max-w-md">
      <form onSubmit={save} className="space-y-4 p-4">
        <h2 className="text-title font-semibold">Edit chat title</h2>
        <div>
          <FieldLabel htmlFor={inputId}>Title</FieldLabel>
          <Input
            id={inputId}
            ref={inputRef}
            size="lg"
            value={title}
            maxLength={255}
            onChange={(event) => setTitle(event.target.value)}
            readOnly={rename.isPending}
          />
        </div>
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={close} disabled={rename.isPending}>Cancel</Button>
          <Button type="submit" variant="primary" disabled={!title.trim() || rename.isPending}>
            {rename.isPending ? 'Saving…' : 'Save'}
          </Button>
        </div>
      </form>
    </Modal>
  );
};
