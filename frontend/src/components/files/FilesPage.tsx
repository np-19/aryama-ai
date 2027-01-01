import { useState } from 'react';
import { Link } from 'react-router';
import {
  Download,
  FolderOpen,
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
import { formatBytes, formatRelative, pluralize } from '../../lib/format';
import type { StorageOrigin, UserFileItem } from '../../types/api';
import { Workbench, WorkbenchHeader } from '../layout/Workbench';
import { Button } from '../ui/Button';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { SearchField, Select } from '../ui/Field';
import { IconButton } from '../ui/IconButton';
import { SaveToSpaceDialog } from './SaveToSpaceDialog';
import '../spaces/space-study.css';
import './files-study.css';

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
  const pct = Math.min(100, (used / quota) * 100);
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
    <Workbench className="study-directory motion-content">
        <WorkbenchHeader title="Files" hideTitle description="Space uploads, chat attachments, and generated files." />

        <section className="study-files-browser" aria-label="Files">
            <div className="study-files-tools">
              <SearchField
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  clearSelection();
                }}
                placeholder="Search files…"
                aria-label="Search files"
              />
              <Select
                aria-label="Filter files by source"
                size="md"
                value={origin}
                onChange={(val) => {
                  setOrigin(String(val) as typeof origin);
                  clearSelection();
                }}
                options={ORIGIN_TABS.map((tab) => ({ value: tab.id, label: tab.id === 'all' ? 'All sources' : tab.label }))}
              />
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

          {selectedFiles.length > 0 && (
            <div className="study-files-selection">
              <span role="status">{selectedFiles.length} selected</span>
              <div>
                <Button size="sm" variant="ghost" onClick={clearSelection}>Clear</Button>
                <Button size="sm" variant="danger" onClick={() => setBulkDeleteTargets(selectedFiles)}>
                  <Trash2 className="size-3.5" aria-hidden="true" />
                  Delete selected
                </Button>
              </div>
            </div>
          )}

              <table className="study-directory-table study-directory-table--files" role="table" aria-label="File results" aria-busy={isPending}>
                <colgroup>
                  <col className="study-files-select-col" /><col /><col className="study-files-source-col" />
                  <col className="study-files-size-col" /><col className="study-files-date-col" /><col className="study-files-actions-col" />
                </colgroup>
                <thead role="rowgroup">
                  <tr role="row">
                    <th scope="col">
                      <input
                        className="ui-checkbox"
                        type="checkbox"
                        aria-label="Select all files"
                        disabled={items.length === 0}
                        checked={allSelected}
                        onChange={toggleAll}
                      />
                    </th>
                    <th scope="col">File</th>
                    <th scope="col" className="study-files-column-head study-files-source">Source</th>
                    <th scope="col" className="study-files-column-head study-files-size">Size</th>
                    <th scope="col" className="study-files-column-head study-files-date">Added</th>
                    <th scope="col" className="study-files-column-head study-files-actions">Actions</th>
                  </tr>
                </thead>
                <tbody role="rowgroup">
                  {isPending && (
                    <tr className="study-files-placeholder">
                      <td><span className="sr-only" role="status">Loading files…</span><span className="ui-loading-shape" aria-hidden="true" /></td>
                      <th scope="row"><div className="study-directory-identity" aria-hidden="true">
                        <span className="study-directory-glyph ui-loading-shape" />
                        <span className="ui-loading-shape" />
                      </div></th>
                      <td className="study-files-source"><span className="ui-loading-shape" aria-hidden="true" /></td>
                      <td className="study-files-size"><span className="ui-loading-shape" aria-hidden="true" /></td>
                      <td className="study-files-date"><span className="ui-loading-shape" aria-hidden="true" /></td>
                      <td className="study-files-actions"><span className="ui-loading-shape" aria-hidden="true" /></td>
                    </tr>
                  )}
                  {isError && !items.length && (
                    <tr><td colSpan={6} className="study-files-state">
                      <div className="study-files-message" role="alert">
                        <p>Could not load your files.</p>
                        <Button size="sm" variant="outline" onClick={() => refetch()}>Retry</Button>
                      </div>
                    </td></tr>
                  )}
                  {!isPending && !isError && !items.length && (
                    <tr><td colSpan={6} className="study-files-state">
                      <div className="study-files-message">
                        <FolderOpen aria-hidden="true" />
                        <div>
                          <h2>{search.trim() || origin !== 'all' ? 'No matching files' : 'No files yet'}</h2>
                          <p>{search.trim() || origin !== 'all' ? 'Try a different search or source.' : 'Files you upload or generate will appear here.'}</p>
                        </div>
                      </div>
                    </td></tr>
                  )}
                  {items.map((item) => (
                    <tr key={item.id} role="row" data-selected={selectedSet.has(item.id) || undefined}>
                      <td>
                        <input
                          className="ui-checkbox"
                          type="checkbox"
                          aria-label={`Select ${item.filename}`}
                          checked={selectedSet.has(item.id)}
                          onChange={() => toggleSelect(item.id)}
                        />
                      </td>
                      <th scope="row">
                        <div className="study-directory-identity">
                          <span className="study-directory-glyph">{fileIcon(item)}</span>
                          <span className="study-directory-name">
                            <span className="study-directory-title" title={item.filename}>{item.filename}</span>
                            <span className="study-directory-description study-files-compact-meta">{formatBytes(item.size_bytes)} · {formatRelative(item.created_at)}</span>
                          </span>
                        </div>
                      </th>
                      <td className="study-files-source">
                        <span>{ORIGIN_BADGE[item.origin]}</span>
                        {item.space_id && item.space_name && (
                          <Link to={`/s/${item.space_id}?tab=sources`} className="study-directory-link">
                            <span>{item.space_name}</span>
                          </Link>
                        )}
                        {item.session_id && (
                          <Link to={`/c/${item.session_id}`} className="study-directory-link">
                            <span>{item.session_title || 'Untitled chat'}</span>
                          </Link>
                        )}
                      </td>
                      <td className="study-files-size">{formatBytes(item.size_bytes)}</td>
                      <td className="study-files-date"><time dateTime={item.created_at}>{formatRelative(item.created_at)}</time></td>
                      <td className="study-files-actions">
                        <div>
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
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            {!isPending && !isError && (
              <div className="study-directory-footer">
                <span>{hasNextPage ? `Showing ${items.length} of ${total} files` : `${total} ${total === 1 ? 'file' : 'files'}`}</span>
                {hasNextPage && <Button
                  size="sm"
                  variant="outline"
                  disabled={isFetchingNextPage}
                  onClick={() => void fetchNextPage()}
                >
                  {isFetchingNextPage ? 'Loading more…' : 'Load more files'}
                </Button>}
              </div>
            )}
        </section>

        {summary && (
          <section className="study-files-storage" aria-labelledby="files-storage-heading">
            <div className="study-files-storage-overview">
              <div className="study-files-storage-head">
                <h2 id="files-storage-heading">Storage</h2>
                <span>{summary.file_count} of {summary.max_files} files used</span>
              </div>
              <p className="study-files-storage-amount">
                <strong>{formatBytes(used)}</strong>
                <span>of {formatBytes(summary.quota_bytes)} used</span>
                <span className="study-files-storage-pct" data-limit={pct >= 90 || undefined}>
                  {used > 0 && pct < 1 ? '<1%' : `${Math.floor(pct)}%`}
                </span>
              </p>
              <div
                className="study-files-meter"
                role="progressbar"
                aria-label="Storage quota used"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round(pct)}
                aria-valuetext={`${formatBytes(used)} of ${formatBytes(summary.quota_bytes)} used`}
                data-limit={pct >= 90 || undefined}
              >
                <span style={{ width: `${used > 0 ? Math.max(pct, 1) : 0}%` }} />
              </div>
            </div>
            <dl className="study-files-storage-breakdown">
              {ORIGIN_TABS.filter((tab) => tab.id !== 'all').map((tab) => {
                const stat = summary.by_origin[tab.id as StorageOrigin];
                const bytes = stat?.bytes ?? 0;
                const count = stat?.count ?? 0;
                return (
                  <div key={tab.id} data-empty={bytes === 0 && count === 0 ? '' : undefined}>
                    <dt>{tab.label}</dt>
                    <dd>{formatBytes(bytes)}</dd>
                    <dd className="study-files-storage-count">{pluralize(count, 'file')}</dd>
                  </div>
                );
              })}
            </dl>
          </section>
        )}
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
    </Workbench>
  );
};
