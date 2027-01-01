import type { RefObject } from 'react';
import { FolderOpen, Upload } from 'lucide-react';
import { FilePickerDialog } from '../files/FilePickerDialog';
import { FloatingPanel } from '../ui/Floating';
import { ListRow } from '../ui/ListRow';
import { MAX_UPLOAD_FILES } from '../../lib/constants';
import type { UserFileItem } from '../../types/api';

interface ComposerAttachMenuProps {
  open: boolean;
  anchorRef: RefObject<HTMLButtonElement | null>;
  panelRef: RefObject<HTMLDivElement | null>;
  isStreaming: boolean;
  attachmentCount: number;
  fileInputRef: RefObject<HTMLInputElement | null>;
  filePickerOpen: boolean;
  supportsVision: boolean;
  onCloseMenu: () => void;
  onOpenFilePicker: () => void;
  onCloseFilePicker: () => void;
  onSelectExistingFiles: (files: UserFileItem[]) => void;
}

export function ComposerAttachMenu({
  open,
  anchorRef,
  panelRef,
  isStreaming,
  attachmentCount,
  fileInputRef,
  filePickerOpen,
  supportsVision,
  onCloseMenu,
  onOpenFilePicker,
  onCloseFilePicker,
  onSelectExistingFiles,
}: ComposerAttachMenuProps) {
  return (
    <>
      <FloatingPanel
        open={open && !isStreaming}
        anchorRef={anchorRef}
        panelRef={panelRef}
        width={256}
        height={152}
        className="chat-popover w-64"
      >
        <p className="chat-popover-heading">
          Attach files <span>{attachmentCount} / {MAX_UPLOAD_FILES}</span>
        </p>
        <div role="menu" aria-label="Attach options">
          <ListRow
            role="menuitem"
            density="default"
            className="cursor-pointer"
            onClick={() => {
              onCloseMenu();
              fileInputRef.current?.click();
            }}
          >
            <Upload className="size-4 shrink-0 text-muted" aria-hidden="true" />
            <span className="min-w-0 flex-1 truncate text-small font-medium text-ink">
              Upload from device
            </span>
          </ListRow>
          <ListRow
            role="menuitem"
            density="default"
            className="cursor-pointer disabled:cursor-not-allowed disabled:opacity-45"
            disabled={attachmentCount >= MAX_UPLOAD_FILES}
            onClick={() => {
              onCloseMenu();
              onOpenFilePicker();
            }}
          >
            <FolderOpen className="size-4 shrink-0 text-muted" aria-hidden="true" />
            <span className="min-w-0 flex-1 truncate text-small font-medium text-ink">
              Choose from My Files
            </span>
          </ListRow>
        </div>
      </FloatingPanel>
      <FilePickerDialog
        open={filePickerOpen}
        onClose={onCloseFilePicker}
        onSelect={onSelectExistingFiles}
        supportsVision={supportsVision}
        maxSelect={Math.max(0, MAX_UPLOAD_FILES - attachmentCount)}
      />
    </>
  );
}
