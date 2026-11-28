import { useState } from 'react';
import { FolderPlus, X } from 'lucide-react';
import { toast } from 'sonner';
import { Modal } from '../ui/Modal';
import { Button } from '../ui/Button';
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
          toast.success(`Space "${created.name}" created.`);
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
          <label htmlFor="space-name" className="label block">
            Name
          </label>
          <input
            id="space-name"
            type="text"
            autoFocus
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. Backend Architecture, Minor Project"
            maxLength={120}
            className="mt-1.5 w-full border border-line-strong bg-raised px-3 py-2 text-small text-ink placeholder:text-note focus:border-ink focus:outline-none"
          />
        </div>

        <div>
          <label htmlFor="space-desc" className="label block">
            Description (optional)
          </label>
          <input
            id="space-desc"
            type="text"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Short summary of what this Space covers"
            maxLength={1000}
            className="mt-1.5 w-full border border-line bg-raised px-3 py-2 text-small text-ink placeholder:text-note focus:border-ink focus:outline-none"
          />
        </div>

        <div>
          <label htmlFor="space-inst" className="label block">
            Custom Instructions (optional)
          </label>
          <textarea
            id="space-inst"
            rows={3}
            value={instruction}
            onChange={(e) => setInstruction(e.target.value)}
            placeholder="Guidelines applied to every chat inside this Space..."
            maxLength={6000}
            className="mt-1.5 w-full resize-none border border-line bg-raised px-3 py-2 text-small leading-5 text-ink placeholder:text-note focus:border-ink focus:outline-none"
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
            {createSpace.isPending ? 'Creating...' : 'Create Space'}
          </Button>
        </div>
      </form>
    </Modal>
  );
};
