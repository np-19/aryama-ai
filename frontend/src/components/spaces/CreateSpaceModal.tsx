import { useRef, useState, type FormEvent } from 'react';
import { toast } from 'sonner';
import { Modal } from '../ui/Modal';
import { DialogHeader } from '../ui/DialogHeader';
import { Button } from '../ui/Button';
import { Input } from '../ui/Field';
import { useCreateSpace } from '../../hooks/useSpaces';
import { DEFAULT_SPACE_ICON, getSpaceIcon } from '../../lib/spaceIcons';
import { SpaceIconPicker } from './SpaceIconPicker';
import { SpaceInstructionsField } from './SpaceInstructionsField';
import type { Space } from '../../types/api';

export interface CreateSpaceModalProps {
  open: boolean;
  onClose: () => void;
  onCreated?: (space: Space) => void;
}

export const CreateSpaceModal = ({ open, onClose, onCreated }: CreateSpaceModalProps) => {
  const [name, setName] = useState('');
  const [icon, setIcon] = useState<string>(DEFAULT_SPACE_ICON);
  const [description, setDescription] = useState('');
  const [instruction, setInstruction] = useState('');
  const createSpace = useCreateSpace();

  const nameRef = useRef<HTMLInputElement | null>(null);
  const close = () => {
    if (!createSpace.isPending) onClose();
  };

  const handleSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const cleanName = name.trim();
    if (!cleanName || createSpace.isPending) return;

    createSpace.mutate(
      {
        name: cleanName,
        icon,
        description: description.trim(),
        system_instruction: instruction.trim()
      },
      {
        onSuccess: (created: Space) => {
          toast.success(`Created ${created.name}.`);
          setName('');
          setIcon(DEFAULT_SPACE_ICON);
          setDescription('');
          setInstruction('');
          onClose();
          onCreated?.(created);
        },
        onError: (err: unknown) => {
          const message = err instanceof Error ? err.message : '';
          toast.error(message || 'Could not create Space.');
        }
      }
    );
  };

  return (
    <Modal
      open={open}
      initialFocusRef={nameRef}
      onClose={close}
      ariaLabel="Create Space"
      className="workspace-form-dialog"
    >
      <DialogHeader
        title="New Space"
        icon={getSpaceIcon(icon).Icon}
        closeLabel="Close new Space dialog"
        onClose={close}
      />

      <form onSubmit={handleSubmit} noValidate className="workspace-form-dialog-form">
        <div className="workspace-form-dialog-body">
          <p className="workspace-form-intro">
            Keep each project’s chats, sources, and standing instructions together.
          </p>

          <section className="settings-group" aria-labelledby="new-space-details-heading">
            <h4 id="new-space-details-heading">Details</h4>
            <div className="settings-rows">
              <div className="workspace-field-row">
                <div className="workspace-field-grid">
                  <div>
                    <label htmlFor="space-name" className="workspace-field-label">Name</label>
                    <Input
                      id="space-name"
                      ref={nameRef}
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      placeholder="e.g. Thesis research"
                      maxLength={120}
                    />
                  </div>
                  <div>
                    <label htmlFor="space-desc" className="workspace-field-label">
                      Description <span className="workspace-field-optional">(optional)</span>
                    </label>
                    <Input
                      id="space-desc"
                      value={description}
                      onChange={(e) => setDescription(e.target.value)}
                      placeholder="One line about this Space"
                      maxLength={1000}
                    />
                  </div>
                </div>
              </div>

              <div className="workspace-field-row">
                <SpaceIconPicker value={icon} onChange={setIcon} />
              </div>
            </div>
          </section>

          <section className="settings-group" aria-labelledby="new-space-instructions-heading">
            <h4 id="new-space-instructions-heading">Instructions</h4>
            <div className="settings-rows">
              <SpaceInstructionsField id="space-inst" rows={4} value={instruction} onChange={setInstruction} optional />
            </div>
          </section>
        </div>

        <footer className="workspace-dialog-footer justify-end!">
          <Button type="button" variant="ghost" onClick={close} disabled={createSpace.isPending}>
            Cancel
          </Button>
          <Button
            type="submit"
            variant="primary"
            disabled={!name.trim() || createSpace.isPending}
          >
            {createSpace.isPending ? 'Creating…' : 'Create Space'}
          </Button>
        </footer>
      </form>
    </Modal>
  );
};
