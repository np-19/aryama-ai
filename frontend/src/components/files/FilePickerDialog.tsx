import { useEffect, useState } from 'react';
import { FileText, FolderOpen, Image as ImageIcon, Search } from 'lucide-react';
import { flattenUserFilePages, useInfiniteUserFiles } from '../../hooks/useFiles';
import { formatBytes } from '../../lib/format';
import type { StorageOrigin, UserFileItem } from '../../types/api';
import { Button } from '../ui/Button';
import { DialogHeader } from '../ui/DialogHeader';
import { Input } from '../ui/Field';
import { Modal } from '../ui/Modal';
import { Skeleton } from '../ui/Skeleton';
import { Tag } from '../ui/Tag';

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
    <Modal open={open} onClose={onClose} ariaLabel="Attach from My Files" className="w-full max-w-lg">
      <DialogHeader
        title="Attach from My Files"
        icon={FolderOpen}
        onClose={onClose}
        closeLabel="Close Attach from My Files dialog"
      />
      <div className="space-y-3 p-4">
        <p className="text-small text-muted">Reuse an existing file without uploading it again.</p>
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search uploaded files…"
            aria-label="Search uploaded files"
            className="pl-9"
          />
        </div>

        <div className="max-h-72 overflow-y-auto rounded-bench border border-line">
          {isPending ? (
            <div className="space-y-2 p-3">
              <Skeleton className="h-9 w-full" />
              <Skeleton className="h-9 w-full" />
              <Skeleton className="h-9 w-full" />
            </div>
          ) : isError ? (
            <div className="flex items-center justify-between p-4 text-small text-muted">
              <span>Could not load your files.</span>
              <Button size="sm" variant="outline" onClick={() => refetch()}>Retry</Button>
            </div>
          ) : items.length === 0 ? (
            <p className="p-6 text-center text-small text-muted">No matching files found.</p>
          ) : (
            <ul className="divide-y divide-line">
              {items.map((item) => {
                const disabled = item.is_image && !supportsVision;
                const checked = Boolean(selectedById[item.id]);
                return (
                  <li key={item.id}>
                    <label
                      className={`flex cursor-pointer items-center gap-3 px-3 py-2.5 text-small hover:bg-surface-secondary/70 ${disabled ? 'cursor-not-allowed opacity-50' : ''}`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={disabled}
                        onChange={() => toggle(item)}
                      />
                      {item.is_image ? (
                        <ImageIcon className="size-4 shrink-0 text-muted" aria-hidden="true" />
                      ) : (
                        <FileText className="size-4 shrink-0 text-muted" aria-hidden="true" />
                      )}
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-medium text-ink">{item.filename}</span>
                        <span className="block text-caption text-muted">
                          {formatBytes(item.size_bytes)}
                          {item.space_name ? ` · ${item.space_name}` : item.session_title ? ` · ${item.session_title}` : ''}
                        </span>
                      </span>
                      <Tag>{ORIGIN_LABELS[item.origin]}</Tag>
                    </label>
                  </li>
                );
              })}
            </ul>
          )}
          {hasNextPage && (
            <div className="border-t border-line bg-surface-secondary/40 p-2 text-center">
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
      <div className="workspace-dialog-footer items-center justify-between gap-3">
        <span className="text-caption text-muted">
          {maxSelect > 0 ? `Select up to ${maxSelect} ${maxSelect === 1 ? 'file' : 'files'}` : 'Attachment limit reached'}
        </span>
        <div className="flex items-center gap-2">
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant="primary" onClick={confirm} disabled={selectedList.length === 0}>
            Attach {selectedList.length > 0 ? `(${selectedList.length})` : ''}
          </Button>
        </div>
      </div>
    </Modal>
  );
};
