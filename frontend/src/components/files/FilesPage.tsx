import { useState } from 'react';
import { Link } from 'react-router';
import {
  Download,
  FileText,
  FolderPlus,
  Image as ImageIcon,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { toast } from 'sonner';
import {
  downloadProtectedFile,
  flattenUserFilePages,
  useBulkDeleteUserFiles,
  useDeleteUserFile,
  useInfiniteUserFiles,
} from '../../hooks/useFiles';
import { formatBytes, formatRelative } from '../../lib/format';
import type { StorageOrigin, UserFileItem } from '../../types/api';
import { Button } from '../ui/Button';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { SearchField, Select } from '../ui/Field';
import { IconButton } from '../ui/IconButton';
import { Skeleton } from '../ui/Skeleton';
import { Tag } from '../ui/Tag';
import { SaveToSpaceDialog } from './SaveToSpaceDialog';

const ORIGIN_TABS: Array<{ id: 'all' | StorageOrigin; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'space_file', label: 'Spaces' },
  { id: 'chat_document', label: 'Chat docs' },
  { id: 'chat_image', label: 'Images' },
  { id: 'generated_output', label: 'Generated' },
];

const ORIGIN_BADGE: Record<StorageOrigin, string> = {
  space_file: 'Space',
  chat_document: 'Chat doc',
  chat_image: 'Image',
  generated_output: 'Generated',
};

const SORT_OPTIONS: ReadonlyArray<{ value: 'largest' | 'newest' | 'oldest' | 'name'; label: string }> = [
  { value: 'largest', label: 'Largest first' },
  { value: 'newest', label: 'Newest first' },
  { value: 'oldest', label: 'Oldest first' },
  { value: 'name', label: 'Name (A–Z)' },
];

function fileIcon(item: UserFileItem) {
  if (item.origin === 'generated_output') return <Sparkles className="size-4 text-muted" aria-hidden="true" />;
  if (item.is_image) return <ImageIcon className="size-4 text-muted" aria-hidden="true" />;
  return <FileText className="size-4 text-muted" aria-hidden="true" />;
}

export const FilesPage = () => {
  const [origin, setOrigin] = useState<'all' | StorageOrigin>('all');
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState<'newest' | 'oldest' | 'largest' | 'smallest' | 'name'>('largest');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [deleteTarget, setDeleteTarget] = useState<UserFileItem | null>(null);
  const [bulkDeleteTargets, setBulkDeleteTargets] = useState<UserFileItem[]>([]);
  const [saveTarget, setSaveTarget] = useState<UserFileItem | null>(null);

  const {
    data,
    isPending,
    isError,
    refetch,
    hasNextPage,
    isFetchingNextPage,
    fetchNextPage,
  } = useInfiniteUserFiles({
    q: search.trim() || undefined,
    origin,
    sort,
    limit: 100,
  });
  const deleteFile = useDeleteUserFile();
  const bulkDelete = useBulkDeleteUserFiles();

  const { items, total, summary } = flattenUserFilePages(data?.pages);
  const used = (summary?.used_bytes ?? 0) + (summary?.pending_bytes ?? 0);
  const quota = summary?.quota_bytes || 1;
  const pct = Math.min(100, Math.round((used / quota) * 100));
  const selectedSet = new Set(selectedIds);
  const selectedFiles = items.filter((item) => selectedSet.has(item.id));
  const allSelected = items.length > 0 && selectedFiles.length === items.length;
  const visibleIds = new Set(items.map((item) => item.id));
  const canConfirmBulkDelete = bulkDeleteTargets.length > 0 &&
    bulkDeleteTargets.every((item) => visibleIds.has(item.id) && selectedSet.has(item.id));
  const clearSelection = () => {
    setSelectedIds([]);
    setBulkDeleteTargets([]);
  };

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]));
  };

  const toggleAll = () => {
    if (allSelected) clearSelection();
    else setSelectedIds(items.map((item) => item.id));
  };

  const confirmSingleDelete = () => {
    if (!deleteTarget) return;
    deleteFile.mutate(deleteTarget.id, {
      onSuccess: ({ freed_bytes }) => {
        toast.success(`Deleted ${deleteTarget.filename} (${formatBytes(freed_bytes)} freed).`);
        setSelectedIds((prev) => prev.filter((id) => id !== deleteTarget.id));
        setDeleteTarget(null);
      },
      onError: (err) => toast.error(err.message || 'Could not delete file.'),
    });
  };

  const handleBulkDelete = () => {
    if (!canConfirmBulkDelete || bulkDelete.isPending) return;
    bulkDelete.mutate(bulkDeleteTargets.map((item) => item.id), {
      onSuccess: ({ deleted_ids, freed_bytes }) => {
        toast.success(`Deleted ${deleted_ids.length} files (${formatBytes(freed_bytes)} freed).`);
        clearSelection();
      },
      onError: (err) => toast.error(err.message || 'Could not delete selected files.'),
    });
  };

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-1 flex-col gap-5 px-4 py-6 sm:px-6">
      <div className="workspace-card space-y-3 p-4">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <div>
            <h1 className="text-heading font-semibold tracking-[-0.02em] text-ink">Your Files</h1>
            <p className="text-small text-muted">
              Manage Space uploads, chat attachments, and generated outputs across your account.
            </p>
          </div>
          {summary && (
            <p className="font-mono text-small tabular-nums text-ink">
              {formatBytes(used)} / {formatBytes(summary.quota_bytes)} · {summary.file_count} / {summary.max_files} files
            </p>
          )}
        </div>

        {summary && (
          <>
            <div className="h-2 w-full overflow-hidden rounded-full bg-surface-tertiary" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label="Storage quota used">
              <div
                className={`h-full transition-all ${pct >= 90 ? 'bg-danger' : 'bg-accent'}`}
                style={{ width: `${pct}%` }}
              />
            </div>
            <div className="flex flex-wrap gap-2 text-caption text-muted">
              {ORIGIN_TABS.filter((tab) => tab.id !== 'all').map((tab) => {
                const stat = summary.by_origin[tab.id as StorageOrigin];
                return (
                  <Tag key={tab.id}>
                    {tab.label}: {formatBytes(stat?.bytes ?? 0)} ({stat?.count ?? 0})
                  </Tag>
                );
              })}
            </div>
          </>
        )}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="Filter files by source">
          {ORIGIN_TABS.map((tab) => (
            <Button
              key={tab.id}
              size="sm"
              variant={origin === tab.id ? 'primary' : 'outline'}
              onClick={() => {
                setOrigin(tab.id);
                clearSelection();
              }}
            >
              {tab.label}
            </Button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="w-48 sm:w-56">
            <SearchField
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                clearSelection();
              }}
              placeholder="Search files…"
              aria-label="Search files"
            />
          </div>
          <div className="w-44 shrink-0">
            <Select
              aria-label="Sort files"
              size="md"
              value={sort}
              onChange={(val) => {
                setSort(String(val) as typeof sort);
                clearSelection();
              }}
              options={SORT_OPTIONS}
            />
          </div>
        </div>
      </div>

      {selectedFiles.length > 0 && (
        <div className="flex items-center justify-between rounded-bench border border-line-strong bg-panel px-3 py-2">
          <span className="text-small font-medium text-ink">
            {selectedFiles.length} selected
          </span>
          <div className="flex items-center gap-2">
            <Button size="sm" variant="ghost" onClick={clearSelection}>Clear</Button>
            <Button size="sm" variant="danger" onClick={() => setBulkDeleteTargets(selectedFiles)}>
              <Trash2 className="size-3.5" aria-hidden="true" />
              Delete selected
            </Button>
          </div>
        </div>
      )}

      <div className="workspace-card overflow-hidden">
        {isPending ? (
          <div className="space-y-2 p-4">
            <Skeleton className="h-11 w-full" />
            <Skeleton className="h-11 w-full" />
            <Skeleton className="h-11 w-full" />
          </div>
        ) : isError ? (
          <div className="flex items-center justify-between p-6 text-small text-muted">
            <span>Could not load your files.</span>
            <Button size="sm" variant="outline" onClick={() => refetch()}>Retry</Button>
          </div>
        ) : items.length === 0 ? (
          <p className="p-8 text-center text-small text-muted">
            No uploaded files match this view.
          </p>
        ) : (
          <ul className="divide-y divide-line">
            <li className="flex items-center gap-3 bg-surface-secondary/50 px-3 py-2 text-caption font-medium text-muted">
              <input
                type="checkbox"
                aria-label="Select all files"
                checked={allSelected}
                onChange={toggleAll}
              />
              <span className="flex-1">File</span>
              <span className="hidden sm:inline">Size</span>
            </li>
            {items.map((item) => (
              <li key={item.id} className="workspace-list-row justify-between gap-3 px-3 py-2.5">
                <div className="flex min-w-0 flex-1 items-center gap-3">
                  <input
                    type="checkbox"
                    aria-label={`Select ${item.filename}`}
                    checked={selectedSet.has(item.id)}
                    onChange={() => toggleSelect(item.id)}
                  />
                  <span className="workspace-row-glyph">{fileIcon(item)}</span>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <p className="truncate text-small font-medium text-ink" title={item.filename}>
                        {item.filename}
                      </p>
                      <Tag>{ORIGIN_BADGE[item.origin]}</Tag>
                    </div>
                    <p className="meta flex flex-wrap items-center gap-x-2 text-caption text-note">
                      <span>{formatBytes(item.size_bytes)}</span>
                      <span>· {formatRelative(item.created_at)}</span>
                      {item.space_id && item.space_name && (
                        <Link to={`/s/${item.space_id}?tab=sources`} className="underline hover:text-ink">
                          Space: {item.space_name}
                        </Link>
                      )}
                      {item.session_id && (
                        <Link to={`/c/${item.session_id}`} className="underline hover:text-ink">
                          Chat: {item.session_title || 'Untitled chat'}
                        </Link>
                      )}
                    </p>
                  </div>
                </div>

                <div className="flex shrink-0 items-center gap-1">
                  <IconButton
                    size="sm"
                    onClick={() => {
                      void downloadProtectedFile(item.download_path, item.filename)
                        .catch(() => toast.error('Could not download file.'));
                    }}
                    title="Download file"
                    label={`Download ${item.filename}`}
                  >
                    <Download />
                  </IconButton>
                  {item.can_save_to_space && (
                    <IconButton
                      size="sm"
                      onClick={() => setSaveTarget(item)}
                      title="Save to Space"
                      label={`Save ${item.filename} to Space`}
                    >
                      <FolderPlus />
                    </IconButton>
                  )}
                  <IconButton
                    size="sm"
                    variant="danger"
                    onClick={() => setDeleteTarget(item)}
                    title="Delete file"
                    label={`Delete ${item.filename}`}
                  >
                    <Trash2 />
                  </IconButton>
                </div>
              </li>
            ))}
          </ul>
        )}
        {hasNextPage && (
          <div className="flex items-center justify-between border-t border-line bg-surface-secondary/40 px-3 py-2.5">
            <span className="text-caption tabular-nums text-muted">
              Showing {items.length} of {total} files
            </span>
            <Button
              size="sm"
              variant="outline"
              disabled={isFetchingNextPage}
              onClick={() => void fetchNextPage()}
            >
              {isFetchingNextPage ? 'Loading more…' : 'Load more files'}
            </Button>
          </div>
        )}
      </div>

      <SaveToSpaceDialog file={saveTarget} onClose={() => setSaveTarget(null)} />

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        onConfirm={confirmSingleDelete}
        busy={deleteFile.isPending}
        title={`Delete ${deleteTarget?.filename}?`}
        description={
          deleteTarget?.origin === 'space_file'
            ? 'This removes the file, its Space source, and search index from the Space.'
            : 'This permanently deletes the stored file and frees its quota while keeping your chat messages.'
        }
        confirmLabel="Delete file"
      />

      <ConfirmDialog
        open={canConfirmBulkDelete}
        onClose={() => setBulkDeleteTargets([])}
        onConfirm={handleBulkDelete}
        busy={bulkDelete.isPending}
        title={`Delete ${bulkDeleteTargets.length} selected files?`}
        description={`${bulkDeleteTargets.slice(0, 3).map((item) => item.filename).join(', ')}${bulkDeleteTargets.length > 3 ? ` and ${bulkDeleteTargets.length - 3} more` : ''}. Space files are removed from their Spaces. Chat messages are kept.`}
        confirmLabel="Delete files"
      />
    </div>
  );
};
