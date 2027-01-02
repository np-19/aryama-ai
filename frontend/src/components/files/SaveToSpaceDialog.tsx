import { useState } from 'react';
import { FileText, FolderPlus, Image as ImageIcon } from 'lucide-react';
import { toast } from 'sonner';
import { formatBytes } from '../../lib/format';
import { useSaveFileToSpace } from '../../hooks/useFiles';
import { useSpaces } from '../../hooks/useSpaces';
import type { UserFileItem } from '../../types/api';
import { Button } from '../ui/Button';
import { DialogHeader } from '../ui/DialogHeader';
import { ErrorState } from '../ui/ErrorState';
import { FieldLabel, Select } from '../ui/Field';
import { Modal } from '../ui/Modal';
import '../../study-panels.css';
import './files-study.css';

export interface SaveToSpaceDialogProps {
  file: UserFileItem | null;
  onClose: () => void;
}

export const SaveToSpaceDialog = ({ file, onClose }: SaveToSpaceDialogProps) => {
  const { data: rawSpaces, isPending, isError, refetch } = useSpaces();
  const spaces = Array.isArray(rawSpaces) ? rawSpaces : [];
  const [selectedSpaceId, setSelectedSpaceId] = useState<string>('');
  const saveToSpace = useSaveFileToSpace();

  const targetSpaceId = spaces.find((space) => space.id === selectedSpaceId)?.id ?? spaces[0]?.id ?? '';
  const close = () => {
    if (!saveToSpace.isPending) onClose();
  };

  const submit = () => {
    if (!file || !targetSpaceId || saveToSpace.isPending) return;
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
    <Modal open={Boolean(file)} onClose={close} ariaLabel="Save to Space" className="study-utility-dialog max-w-md">
      <DialogHeader
        title="Save to Space"
        icon={FolderPlus}
        onClose={close}
        closeLabel="Close Save to Space dialog"
      />
      <div className="study-utility-body space-y-4">
        {file && (
          <div className="study-file-save-summary">
            <span className="study-picker-icon" aria-hidden="true">
              {file.is_image ? <ImageIcon /> : <FileText />}
            </span>
            <div>
              <p><strong>{file.filename}</strong></p>
              <p>{formatBytes(file.size_bytes)} · The original stays in Your Files.</p>
            </div>
          </div>
        )}
        {isPending ? (
          <p className="text-small text-muted" role="status">Loading Spaces…</p>
        ) : isError ? (
          <ErrorState
            className="study-file-save-status"
            message="Could not load your Spaces."
            size="sm"
            onRetry={() => refetch()}
          />
        ) : spaces.length === 0 ? (
          <p className="text-small text-muted">Create a Space first to save files to it.</p>
        ) : (
          <div className="space-y-1.5">
            <FieldLabel htmlFor="save-to-space-select">Destination Space</FieldLabel>
            <Select
              id="save-to-space-select"
              aria-label="Destination Space"
              value={targetSpaceId}
              onChange={(val) => setSelectedSpaceId(String(val))}
              options={spaces.map((space) => ({ value: space.id, label: space.name }))}
            />
          </div>
        )}
      </div>
      <div className="workspace-dialog-footer study-utility-actions">
        <Button variant="ghost" onClick={close} disabled={saveToSpace.isPending}>Cancel</Button>
        <Button
          variant="primary"
          onClick={submit}
          disabled={isPending || isError || !targetSpaceId || saveToSpace.isPending}
        >
          {saveToSpace.isPending ? 'Saving…' : 'Save to Space'}
        </Button>
      </div>
    </Modal>
  );
};
