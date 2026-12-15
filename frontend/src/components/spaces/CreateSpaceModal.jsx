import { useRef, useState } from 'react';
import { X } from 'lucide-react';
import { toast } from 'sonner';
import { Modal } from '../ui/Modal';
import { Button } from '../ui/Button';
import { FieldLabel, Input, Textarea } from '../ui/Field';
import { useCreateSpace } from '../../hooks/useSpaces';
import { DEFAULT_SPACE_ICON } from '../../lib/spaceIcons';
import { SpaceIconPicker } from './SpaceIconPicker';
import { IconButton } from '../ui/IconButton';

export const CreateSpaceModal = ({ open, onClose, onCreated }) => {
  const [name, setName] = useState('');
  const [icon, setIcon] = useState(DEFAULT_SPACE_ICON);
  const [description, setDescription] = useState('');
  const [instruction, setInstruction] = useState('');
  const createSpace = useCreateSpace();

  const nameRef = useRef(null);

  const handleSubmit = (e) => {
    e.preventDefault();
    const cleanName = name.trim();
    if (!cleanName) return;

    createSpace.mutate(
      {
        name: cleanName,
        icon,
        description: description.trim(),
        system_instruction: instruction.trim()
      },
      {
        onSuccess: (created) => {
          toast.success(`Created ${created.name}.`);
          setName('');
          setIcon(DEFAULT_SPACE_ICON);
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
      initialFocusRef={nameRef}
      onClose={onClose}
      ariaLabel="Create Space"
      className="w-full max-w-md p-0"
    >
      <header className="flex h-12 items-center justify-between border-b border-line px-4">
        <h2 className="text-title font-semibold">New Space</h2>
        <IconButton
          onClick={onClose}
          label="Close"
        >
          <X />
        </IconButton>
      </header>

      <form onSubmit={handleSubmit} noValidate className="space-y-4 p-4">
        <div>
          <FieldLabel htmlFor="space-name">Name</FieldLabel>
          <Input
            id="space-name"
            ref={nameRef}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. Thesis research"
            maxLength={120}
            className="h-9"
          />
        </div>

        <SpaceIconPicker value={icon} onChange={setIcon} />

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
