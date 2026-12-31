import { useState } from 'react';
import { FolderPlus } from 'lucide-react';
import { toast } from 'sonner';
import { useSaveFileToSpace } from '../../hooks/useFiles';
import { useSpaces } from '../../hooks/useSpaces';
import type { UserFileItem } from '../../types/api';
import { Button } from '../ui/Button';
import { DialogHeader } from '../ui/DialogHeader';
import { Modal } from '../ui/Modal';

export interface SaveToSpaceDialogProps {
  file: UserFileItem | null;
  onClose: () => void;
}

export const SaveToSpaceDialog = ({ file, onClose }: SaveToSpaceDialogProps) => {
  const { data: rawSpaces, isPending } = useSpaces();
  const spaces = Array.isArray(rawSpaces) ? rawSpaces : [];
  const [selectedSpaceId, setSelectedSpaceId] = useState<string>('');
  const saveToSpace = useSaveFileToSpace();

  const targetSpaceId = selectedSpaceId || spaces[0]?.id || '';

  const submit = () => {
    if (!file || !targetSpaceId) return;
    saveToSpace.mutate(
      { fileId: file.id, spaceId: targetSpaceId },
      {
        onSuccess: () => {
          toast.success(`Added ${file.filename} to Space.`);
          onClose();
        },
        onError: (err) => toast.error(err.message || 'Could not add file to Space.'),
      },
    );
  };

  return (
    <Modal open={Boolean(file)} onClose={onClose} ariaLabel="Save to Space" className="w-full max-w-md">
      <DialogHeader
        title="Save to Space"
        icon={FolderPlus}
        onClose={onClose}
        closeLabel="Close Save to Space dialog"
      />
      <div className="space-y-3 p-4">
        {file && (
          <p className="text-small text-muted">Copy {file.filename} into a Space knowledge base.</p>
        )}
        {isPending ? (
          <p className="text-small text-muted">Loading Spaces…</p>
        ) : spaces.length === 0 ? (
          <p className="text-small text-muted">Create a Space first to save files to it.</p>
        ) : (
          <label className="block space-y-1.5 text-small">
            <span className="font-medium text-ink">Destination Space</span>
            <select
              value={targetSpaceId}
              onChange={(e) => setSelectedSpaceId(e.target.value)}
              className="ui-input-field w-full"
            >
              {spaces.map((space) => (
                <option key={space.id} value={space.id}>
                  {space.name}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      <div className="workspace-dialog-footer justify-end!">
        <Button variant="ghost" onClick={onClose}>Cancel</Button>
        <Button
          variant="primary"
          onClick={submit}
          disabled={!targetSpaceId || saveToSpace.isPending}
        >
          {saveToSpace.isPending ? 'Saving…' : 'Save to Space'}
        </Button>
      </div>
    </Modal>
  );
};
