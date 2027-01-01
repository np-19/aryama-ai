import { useEffect, useState } from 'react';
import { FileText, FolderOpen, Image as ImageIcon } from 'lucide-react';
import { flattenUserFilePages, useInfiniteUserFiles } from '../../hooks/useFiles';
import { formatBytes } from '../../lib/format';
import type { StorageOrigin, UserFileItem } from '../../types/api';
import { Button } from '../ui/Button';
import { DialogHeader } from '../ui/DialogHeader';
import { SearchField } from '../ui/Field';
import { Modal } from '../ui/Modal';
import { LoadingState } from '../ui/LoadingState';
import '../../study-panels.css';
import './files-study.css';

const ORIGIN_LABELS: Record<StorageOrigin, string> = {
  space_file: 'Space',
  chat_document: 'Chat doc',
  chat_image: 'Image',
  generated_output: 'Generated',
};

export interface FilePickerDialogProps {
  open: boolean;
  onClose: () => void;
  onSelect: (files: UserFileItem[]) => void;
  supportsVision: boolean;
  maxSelect: number;
}

export const FilePickerDialog = ({
  open,
  onClose,
  onSelect,
  supportsVision,
  maxSelect,
}: FilePickerDialogProps) => {
  const [search, setSearch] = useState('');
  const [selectedById, setSelectedById] = useState<Record<string, UserFileItem>>({});
  const {
    data,
    isPending,
    isError,
    refetch,
    hasNextPage,
    isFetchingNextPage,
    fetchNextPage,
  } = useInfiniteUserFiles(
    { q: search.trim() || undefined, sort: 'newest', limit: 50 },
    open,
  );

  useEffect(() => {
    if (!open) setSelectedById({});
  }, [open]);

  const { items } = flattenUserFilePages(data?.pages);
  const selectedList = Object.values(selectedById);

  const toggle = (item: UserFileItem) => {
    if (item.is_image && !supportsVision) return;
    setSelectedById((prev) => {
      if (prev[item.id]) {
        const next = { ...prev };
        delete next[item.id];
        return next;
      }
      if (Object.keys(prev).length >= maxSelect) return prev;
      return { ...prev, [item.id]: item };
    });
  };

  const confirm = () => {
    onSelect(selectedList);
    setSelectedById({});
    onClose();
  };

  return (
    <Modal open={open} onClose={onClose} ariaLabel="Attach from My Files" className="study-utility-dialog max-w-xl">
      <DialogHeader
        title="Attach from My Files"
        icon={FolderOpen}
        onClose={onClose}
        closeLabel="Close Attach from My Files dialog"
      />
      <div className="study-utility-body space-y-3">
        <p className="text-small text-muted">Reuse an existing file without uploading it again.</p>
        <SearchField
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search uploaded files…"
          aria-label="Search uploaded files"
        />

        <div className="study-file-picker-head" aria-hidden="true">
          <span>File</span><span>Source</span>
        </div>
        <div className="study-picker-list study-file-picker-list">
          {isPending ? (
            <LoadingState>Loading files…</LoadingState>
          ) : isError ? (
            <div className="flex flex-wrap items-center justify-between gap-2 p-4 text-small text-muted" role="alert">
              <span>Could not load your files.</span>
              <Button size="sm" variant="outline" onClick={() => refetch()}>Retry</Button>
            </div>
          ) : items.length === 0 ? (
            <p className="study-picker-empty text-small text-muted">No matching files found.</p>
          ) : (
            <ul>
              {items.map((item) => {
                const checked = Boolean(selectedById[item.id]);
                const unsupported = item.is_image && !supportsVision;
                const disabled = unsupported || (!checked && selectedList.length >= maxSelect);
                return (
                  <li key={item.id}>
                    <label className="study-picker-row">
                      <input
                        className="ui-checkbox"
                        type="checkbox"
                        aria-label={`Select ${item.filename}`}
                        checked={checked}
                        disabled={disabled}
                        onChange={() => toggle(item)}
                      />
                      <span className="study-picker-icon" aria-hidden="true">
                        {item.is_image ? <ImageIcon /> : <FileText />}
                      </span>
                      <span className="study-picker-file">
                        <span className="block truncate font-medium text-ink" title={item.filename}>{item.filename}</span>
                        <span className="block truncate text-caption text-muted">
                          {unsupported ? 'Requires a model that supports images' : formatBytes(item.size_bytes)}
                          {item.space_name ? ` · ${item.space_name}` : item.session_title ? ` · ${item.session_title}` : ''}
                        </span>
                      </span>
                      <span className="study-file-picker-origin">{ORIGIN_LABELS[item.origin]}</span>
                    </label>
                  </li>
                );
              })}
            </ul>
          )}
          {hasNextPage && (
            <div className="study-picker-pagination">
              <Button
                size="sm"
                variant="outline"
                disabled={isFetchingNextPage}
                onClick={() => void fetchNextPage()}
              >
                {isFetchingNextPage ? 'Loading more…' : 'Load more'}
              </Button>
            </div>
          )}
        </div>
      </div>
      <div className="workspace-dialog-footer study-utility-actions study-picker-footer">
        <span className="text-small tabular-nums text-muted" role="status">
          {maxSelect > 0 ? `${selectedList.length} of ${maxSelect} selected` : 'Attachment limit reached'}
        </span>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant="primary" onClick={confirm} disabled={selectedList.length === 0}>
            Attach {selectedList.length > 0 ? `(${selectedList.length})` : ''}
          </Button>
        </div>
      </div>
    </Modal>
  );
};
