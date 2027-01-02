import { useRef, useState } from 'react';
import {
  Check,
  Download,
  FileText,
  Github,
  Globe,
  Loader2,
  Pencil,
  RefreshCw,
  StickyNote,
  Trash2,
  Upload
} from 'lucide-react';
import { toast } from 'sonner';
import { downloadProtectedFile } from '../../hooks/useFiles';
import { useDeleteSpaceFile, useDeleteSpaceSource, useSyncSpaceSource } from '../../hooks/useSpaces';
import { useSpaceUploads } from '../../hooks/useSpaceUploads';
import { describeIndexProgress } from '../../lib/spaceUpload';
import { cn } from '../../lib/cn';
import { DOC_ACCEPT } from '../../lib/constants';
import { formatBytes, formatRelative, pluralize } from '../../lib/format';
import { Button } from '../ui/Button';
import { CircleProgress } from '../ui/CircleProgress';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { EmptyState } from '../ui/EmptyState';
import { IconButton } from '../ui/IconButton';
import { Tag } from '../ui/Tag';
import type { Space, SpaceDocument, SpaceSource } from '../../types/api';
import { NoteSourceDialog } from './NoteSourceDialog';
import { UrlSourceDialog } from './UrlSourceDialog';
import { GitHubSourceDialog } from './GitHubSourceDialog';
import './space-study.css';

type SourceDialog =
  | { kind: 'url' }
  | { kind: 'note'; note?: SpaceSource }
  | { kind: 'github' };
export interface SpaceSourcesProps {
  space: Space;
  files: SpaceDocument[];
  sources?: SpaceSource[];
  hidden?: boolean;
}

function sourceIcon(kind: SpaceSource['kind']) {
  switch (kind) {
    case 'github_repo':
      return <Github aria-hidden="true" />;
    case 'url':
      return <Globe aria-hidden="true" />;
    case 'note':
      return <StickyNote aria-hidden="true" />;
    default:
      return <FileText aria-hidden="true" />;
  }
}

function sourceSubtitle(src: SpaceSource, fileDoc?: SpaceDocument): string {
  const cfg = src.config ?? {};
  if (src.kind === 'file') {
    const pages = fileDoc?.total_pages;
    const ext = typeof cfg.file_type === 'string' ? cfg.file_type.toUpperCase() : '';
    const size = fileDoc?.size_bytes != null ? formatBytes(fileDoc.size_bytes) : null;
    return [ext || null, size, pages && (src.status === 'ready' || pages > 1) ? pluralize(pages, 'page') : null].filter(Boolean).join(' · ');
  }
  if (src.kind === 'note') {
    const chars = typeof cfg.content === 'string' ? cfg.content.length : 0;
    return `Note${chars ? ` · ${chars.toLocaleString()} chars` : ''}`;
  }
  if (src.kind === 'url') {
    const mode = cfg.crawl_mode === 'docs_prefix' ? 'Docs crawl' : 'Web page';
    const pages = src.item_count > 0 ? pluralize(src.item_count, 'page') : null;
    const synced = src.last_synced_at ? `Synced ${formatRelative(src.last_synced_at)}` : null;
    return [mode, pages, synced].filter(Boolean).join(' · ');
  }
  const branch = typeof cfg.branch === 'string' && cfg.branch ? cfg.branch : 'default';
  const items = typeof cfg.file_count === 'number' ? pluralize(cfg.file_count, 'file') : 'Live search';
  const synced = src.last_synced_at ? `Synced ${formatRelative(src.last_synced_at)}` : null;
  return [`${branch}`, items, synced].filter(Boolean).join(' · ');
}

export const SpaceSources = ({ space, files, sources, hidden }: SpaceSourcesProps) => {
  const { id: spaceId } = space;
  const deleteFile = useDeleteSpaceFile(spaceId);
  const syncSource = useSyncSpaceSource(spaceId);
  const deleteSource = useDeleteSpaceSource(spaceId);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [dragging, setDragging] = useState(false);
  const [removeTarget, setRemoveTarget] = useState<SpaceSource | null>(null);
  const [dialog, setDialog] = useState<SourceDialog | null>(null);
  const dialogProps = { spaceId, onClose: () => setDialog(null) };

  const fileDocById = new Map(files.map((f) => [f.id, f]));
  const effectiveSources: SpaceSource[] = sources ?? [];

  const { uploadQueue, isUploading, handleUpload, retryUpload, dismissUpload } = useSpaceUploads(space, sources);

  const confirmRemove = () => {
    if (!removeTarget) return;
    if (removeTarget.kind === 'file' && removeTarget.document_id && !sources) {
      deleteFile.mutate(removeTarget.document_id, {
        onSuccess: () => {
          toast.success(`Removed ${removeTarget.title}.`);
          setRemoveTarget(null);
        },
        onError: (err) => toast.error(err.message || 'Could not remove file.'),
      });
      return;
    }
    deleteSource.mutate(removeTarget.id, {
      onSuccess: () => {
        toast.success(`Removed ${removeTarget.title}.`);
        setRemoveTarget(null);
      },
      onError: (err) => toast.error(err.message || 'Could not remove source.'),
    });
  };

  return (
    <div hidden={hidden}>
      <div className="study-collection">
        <header className="study-collection-head study-collection-head--inline">
          <div>
            <h2>Source library</h2>
            <p>Material Aryama can reference in this Space.</p>
          </div>
          <div className="study-collection-actions">
            <Button
              variant="primary"
              className="study-action"
              size="sm"
              disabled={isUploading}
              onClick={() => fileInputRef.current?.click()}
            >
              <Upload aria-hidden="true" />
              {isUploading ? 'Adding files…' : 'Upload files'}
            </Button>
            <Button variant="outline" size="sm" onClick={() => setDialog({ kind: 'url' })}>
              <Globe aria-hidden="true" />
              Add URL
            </Button>
            <Button variant="outline" size="sm" onClick={() => setDialog({ kind: 'note' })}>
              <StickyNote aria-hidden="true" />
              New note
            </Button>
            <Button variant="outline" size="sm" onClick={() => setDialog({ kind: 'github' })}>
              <Github aria-hidden="true" />
              Add GitHub repo
            </Button>
          </div>
        </header>

        <input
          ref={fileInputRef}
          type="file"
          multiple
          disabled={isUploading}
          accept={DOC_ACCEPT}
          className="hidden"
          onChange={(e) => {
            handleUpload(Array.from(e.target.files || []));
            e.target.value = '';
          }}
        />

        <section className="study-panel-card study-sources-card" aria-label="Source library">
          <div
            aria-disabled={isUploading || undefined}
            onDragOver={(e) => {
              e.preventDefault();
              if (isUploading) {
                setDragging(false);
                return;
              }
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragging(false);
              if (isUploading) return;
              handleUpload(Array.from(e.dataTransfer.files || []));
            }}
            className="study-source-drop"
            data-dragging={dragging || undefined}
          >
            <span className="study-source-drop-glyph"><Upload aria-hidden="true" /></span>
            <div className="study-source-drop-copy">
              <p>Drop files here, up to 10 at once</p>
              <p>Up to 100 MiB per file. Sources are searchable in all chats in this Space.</p>
            </div>
          </div>

          {uploadQueue.length > 0 && (
            <section className="study-upload-queue" aria-live="polite">
              <header>
                <h3>File uploads</h3>
                <span>
                  {uploadQueue.filter((i) => i.status === 'done' || i.status === 'accepted').length} / {uploadQueue.length}
                </span>
              </header>
              <ul>
                {uploadQueue.map((item) => (
                  <li key={item.id}>
                    <div className="study-upload-row">
                      <div className="study-upload-name">
                        {item.status === 'queued' && (
                          <CircleProgress value={0} size={16} strokeWidth={2} label={`Queued ${item.name}`} />
                        )}
                        {item.status === 'uploading' && (
                          <CircleProgress value={item.percent} size={16} strokeWidth={2} label={`Uploading ${item.name}`} />
                        )}
                        {item.status === 'indexing' && (
                          <CircleProgress
                            value={item.indexProgress?.percent ?? null}
                            size={16}
                            strokeWidth={2}
                            label={item.indexProgress ? `${item.indexProgress.label} for ${item.name}` : `Indexing ${item.name}`}
                          />
                        )}
                        {item.status === 'accepted' && (
                          <CircleProgress value={null} size={16} strokeWidth={2} label={`Queued for indexing ${item.name}`} />
                        )}
                        {item.status === 'done' && <Check className="size-3.5 shrink-0 text-success" />}
                        <span>{item.name}</span>
                      </div>
                      <span className="study-upload-status">
                        {item.status === 'queued' && `Queued · ${formatBytes(item.size)}`}
                        {item.status === 'uploading' && `Uploading ${item.percent}%`}
                        {item.status === 'indexing' && (item.indexProgress
                          ? `${item.indexProgress.label}${item.indexProgress.percent == null ? '…' : ` ${item.indexProgress.percent}%`}`
                          : 'Indexing…')}
                        {item.status === 'accepted' && 'Queued for indexing'}
                        {item.status === 'done' && 'Added'}
                        {item.status === 'error' && (
                          <span className="inline-flex items-center gap-1.5">
                            {item.file && (
                              <Button
                                variant="outline"
                                size="mini"
                                mono
                                disabled={isUploading}
                                onClick={() => void retryUpload(item.id)}
                              >
                                Retry
                              </Button>
                            )}
                            <Button
                              variant="danger"
                              size="mini"
                              mono
                              onClick={() => dismissUpload(item.id)}
                            >
                              Dismiss
                            </Button>
                          </span>
                        )}
                      </span>
                    </div>
                    {item.error && <p className="study-row-error">{item.error}</p>}
                  </li>
                ))}
              </ul>
            </section>
          )}

          {effectiveSources.length === 0 ? (
            <EmptyState
              icon={FileText}
              title="No sources yet"
              description="Upload files, add a web URL, write a note, or connect a GitHub repository."
            />
          ) : (
            <table className="study-sources-table" aria-label="Sources">
              <colgroup>
                <col />
                <col className="study-source-status-col" />
                <col className="study-source-actions-col" />
              </colgroup>
              <thead>
                <tr>
                  <th scope="col">Source</th>
                  <th scope="col">Status</th>
                  <th scope="col" className="study-table-actions">Actions</th>
                </tr>
              </thead>
              <tbody>
                {effectiveSources.map((src) => {
                  const fileDoc = src.document_id ? fileDocById.get(src.document_id) : undefined;
                  const isBusy = src.status === 'queued' || src.status === 'syncing';
                  const indexProgress = src.kind === 'file' && src.status === 'syncing'
                    ? describeIndexProgress(src.config?.index_progress)
                    : null;
                  return (
                    <tr key={src.id}>
                      <th scope="row">
                        <div className="study-directory-identity">
                          <span className="study-source-glyph">{sourceIcon(src.kind)}</span>
                          <div className="study-source-info">
                            <p className="study-row-title">{src.title}</p>
                            <p className="study-row-meta">{sourceSubtitle(src, fileDoc)}</p>
                            {src.error_message && <p className="study-row-error">{src.error_message}</p>}
                            {Array.isArray(src.config?.ocr_warnings) && src.config.ocr_warnings.length > 0 && (
                              <p className="study-row-meta">{String(src.config.ocr_warnings[0])}</p>
                            )}
                          </div>
                        </div>
                      </th>
                      <td>
                        <div className="study-source-status">
                          {(Boolean(src.config?.ocr_used) || Boolean(fileDoc?.ocr_used)) && (
                            <Tag tone="subtle">OCR</Tag>
                          )}
                          {src.status === 'ready' && (
                            <span className="study-source-ready">
                              <span className="study-status-dot" aria-hidden="true" />
                              Ready
                            </span>
                          )}
                          {src.status === 'queued' && <Tag tone="subtle">Queued</Tag>}
                          {src.status === 'syncing' && (
                            <Tag tone="strong">
                              {src.kind === 'file' ? (
                                <CircleProgress
                                  value={indexProgress?.percent ?? null}
                                  size={14}
                                  strokeWidth={2}
                                  label={indexProgress?.percent != null ? `${indexProgress.label} for ${src.title}` : undefined}
                                />
                              ) : (
                                <Loader2 className="size-3 animate-spin motion-reduce:animate-none" aria-hidden="true" />
                              )}
                              {src.kind === 'file' ? indexProgress?.label ?? 'Indexing…' : 'Syncing'}
                              {indexProgress?.percent != null && ` ${indexProgress.percent}%`}
                            </Tag>
                          )}
                          {src.status === 'error' && <Tag tone="warning">Error</Tag>}
                          {src.status === 'disconnected' && <Tag tone="warning">Disconnected</Tag>}
                        </div>
                      </td>
                      <td className="study-table-actions">
                        <div className="study-row-actions">
                          {src.kind === 'file' && src.document_id && (
                            <IconButton
                              size="sm"
                              onClick={() => {
                                void downloadProtectedFile(
                                  `/api/spaces/${spaceId}/files/${src.document_id}/download`,
                                  src.title,
                                ).catch(() => toast.error('Could not download file.'));
                              }}
                              title="Download file"
                              label={`Download ${src.title}`}
                            >
                              <Download />
                            </IconButton>
                          )}
                          {src.kind === 'note' && (
                            <IconButton
                              size="sm"
                              onClick={() => setDialog({ kind: 'note', note: src })}
                              title="Edit note"
                              label={`Edit ${src.title}`}
                            >
                              <Pencil />
                            </IconButton>
                          )}
                          {(src.kind === 'url' || src.kind === 'github_repo' || (src.kind === 'file' && src.status === 'error')) && (
                            <IconButton
                              size="sm"
                              disabled={isBusy || src.status === 'disconnected' || syncSource.isPending}
                              onClick={() =>
                                syncSource.mutate(src.id, {
                                  onSuccess: () => toast.success(
                                    src.kind === 'file' ? `Retrying indexing for ${src.title}…` : `Syncing ${src.title}…`,
                                  ),
                                  onError: (err) => toast.error(
                                    err.message || (src.kind === 'file' ? 'Could not retry indexing.' : 'Could not start sync.'),
                                  ),
                                })
                              }
                              title={src.kind === 'file' ? 'Retry indexing' : 'Re-sync source'}
                              label={src.kind === 'file' ? `Retry indexing ${src.title}` : `Re-sync ${src.title}`}
                            >
                              <RefreshCw className={cn(isBusy && 'animate-spin motion-reduce:animate-none')} />
                            </IconButton>
                          )}
                          <IconButton
                            size="sm"
                            variant="danger"
                            onClick={() => setRemoveTarget(src)}
                            disabled={deleteSource.isPending || deleteFile.isPending}
                            title="Remove source"
                            label={`Remove ${src.title}`}
                          >
                            <Trash2 />
                          </IconButton>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}

          {effectiveSources.length > 0 && (
            <footer className="study-panel-footer">
              <span>{pluralize(effectiveSources.length, 'source')}</span>
            </footer>
          )}
        </section>
      </div>

      {dialog?.kind === 'url' && <UrlSourceDialog {...dialogProps} />}
      {dialog?.kind === 'note' && <NoteSourceDialog {...dialogProps} editingNote={dialog.note} />}
      {dialog?.kind === 'github' && <GitHubSourceDialog {...dialogProps} />}

      <ConfirmDialog
        open={Boolean(removeTarget)}
        onClose={() => setRemoveTarget(null)}
        onConfirm={confirmRemove}
        busy={deleteSource.isPending || deleteFile.isPending}
        title="Remove source?"
        subject={removeTarget?.title}
        description="Chats in this Space will no longer be able to search or cite this source."
        confirmLabel="Remove source"
      />
    </div>
  );
};
