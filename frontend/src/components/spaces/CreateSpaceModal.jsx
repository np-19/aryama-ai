import { useState } from 'react';
import { FolderPlus, X } from 'lucide-react';
import { toast } from 'sonner';
import { Modal } from '../ui/Modal';
import { Button } from '../ui/Button';
import { FieldLabel, Input, Textarea } from '../ui/Field';
import { useCreateSpace } from '../../hooks/useSpaces';

export const CreateSpaceModal = ({ open, onClose, onCreated }) => {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [instruction, setInstruction] = useState('');
  const createSpace = useCreateSpace();

  if (!open) return null;

  const handleSubmit = (e) => {
    e.preventDefault();
    const cleanName = name.trim();
    if (!cleanName) return;

    createSpace.mutate(
      {
        name: cleanName,
        description: description.trim(),
        system_instruction: instruction.trim()
      },
      {
        onSuccess: (created) => {
          toast.success(`Created ${created.name}.`);
          setName('');
          setDescription('');
          setInstruction('');
          onClose();
          onCreated?.(created);
        },
        onError: (err) => {
          toast.error(err?.message || 'Could not create Space.');
        }
      }
    );
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      ariaLabel="Create Space"
      className="w-full max-w-md border border-line-strong bg-panel p-0"
    >
      <header className="flex h-12 items-center justify-between border-b border-line px-4">
        <div className="flex items-center gap-2">
          <FolderPlus className="size-4 text-muted" />
          <span className="text-small font-semibold tracking-[-0.01em] text-ink">
            New Space
          </span>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="flex size-7 items-center justify-center text-muted hover:bg-hover hover:text-ink"
          aria-label="Close"
        >
          <X className="size-4" />
        </button>
      </header>

      <form onSubmit={handleSubmit} className="space-y-4 p-4">
        <div>
          <FieldLabel htmlFor="space-name">Name</FieldLabel>
          <Input
            id="space-name"
            autoFocus
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. Thesis research"
            maxLength={120}
            className="h-9"
          />
        </div>

        <div>
          <FieldLabel htmlFor="space-desc">Description (optional)</FieldLabel>
          <Input
            id="space-desc"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="One line about this Space"
            maxLength={1000}
            className="h-9"
          />
        </div>

        <div>
          <FieldLabel htmlFor="space-inst">Instructions (optional)</FieldLabel>
          <Textarea
            id="space-inst"
            rows={3}
            value={instruction}
            onChange={(e) => setInstruction(e.target.value)}
            placeholder="Applied to every chat in this Space"
            maxLength={6000}
          />
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-line pt-3">
          <Button variant="ghost" size="sm" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            variant="primary"
            size="sm"
            disabled={!name.trim() || createSpace.isPending}
          >
            {createSpace.isPending ? 'Creating…' : 'Create Space'}
          </Button>
        </div>
      </form>
    </Modal>
  );
};
