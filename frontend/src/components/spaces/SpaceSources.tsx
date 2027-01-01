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
import { IconButton } from '../ui/IconButton';
import { Tag } from '../ui/Tag';
import type { Space, SpaceDocument, SpaceSource } from '../../types/api';
import { NoteSourceDialog } from './NoteSourceDialog';
import { UrlSourceDialog } from './UrlSourceDialog';
import { GitHubSourceDialog } from './GitHubSourceDialog';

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

  const { uploadQueue, isUploading, handleUpload, dismissUpload } = useSpaceUploads(space, sources);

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
      <div className="space-y-4">
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" disabled={isUploading} onClick={() => fileInputRef.current?.click()}>
            <Upload className="size-3.5" aria-hidden="true" />
            {isUploading ? 'Adding files…' : 'Upload files'}
          </Button>
          <Button variant="outline" size="sm" onClick={() => setDialog({ kind: 'url' })}>
            <Globe className="size-3.5" aria-hidden="true" />
            Add URL
          </Button>
          <Button variant="outline" size="sm" onClick={() => setDialog({ kind: 'note' })}>
            <StickyNote className="size-3.5" aria-hidden="true" />
            New note
          </Button>
          <Button variant="outline" size="sm" onClick={() => setDialog({ kind: 'github' })}>
            <Github className="size-3.5" aria-hidden="true" />
            Add GitHub repo
          </Button>
        </div>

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
          className={cn(
            'flex flex-col items-center rounded-surface border border-dashed px-4 py-5 text-center transition-colors',
            dragging ? 'border-accent bg-accent-tint' : 'border-line-strong bg-canvas',
            isUploading && 'opacity-60',
          )}
        >
          <Upload className="size-4 text-muted" />
          <p className="mt-1.5 text-small font-medium text-ink">
            Drop files here, up to 10 at once
          </p>
          <p className="mt-0.5 text-small text-muted">
            Up to 100 MiB per file. Sources are searchable in all chats in this Space.
          </p>
        </div>

        {uploadQueue.length > 0 && (
          <div className="workspace-card space-y-2 p-3" aria-live="polite">
            <div className="flex items-center justify-between">
              <span className="text-small font-semibold">File uploads</span>
              <span className="font-mono text-caption text-note">
                {uploadQueue.filter((i) => i.status === 'done' || i.status === 'accepted').length} / {uploadQueue.length}
              </span>
            </div>
            <div className="space-y-2">
              {uploadQueue.map((item) => (
                <div key={item.id} className="rounded-bench border border-line bg-panel px-2.5 py-2">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-1.5">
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
                      {item.status === 'done' && <Check className="size-3.5 shrink-0 text-accent" />}
                      <span className="truncate text-small font-medium text-ink" title={item.name}>
                        {item.name}
                      </span>
                    </div>
                    <span className="shrink-0 font-mono text-caption text-muted">
                      {item.status === 'queued' && `Queued · ${formatBytes(item.size)}`}
                      {item.status === 'uploading' && `Uploading ${item.percent}%`}
                      {item.status === 'indexing' && (item.indexProgress
                        ? `${item.indexProgress.label}${item.indexProgress.percent == null ? '…' : ` ${item.indexProgress.percent}%`}`
                        : 'Indexing…')}
                      {item.status === 'accepted' && 'Queued for indexing'}
                      {item.status === 'done' && 'Added'}
                      {item.status === 'error' && (
                        <Button
                          variant="danger"
                          size="mini"
                          mono
                          onClick={() => dismissUpload(item.id)}
                        >
                          Failed · Dismiss
                        </Button>
                      )}
                    </span>
                  </div>
                  {item.error && <p className="mt-1 text-caption text-danger">{item.error}</p>}
                </div>
              ))}
            </div>
          </div>
        )}

        {effectiveSources.length === 0 ? (
          <p className="mt-4 text-center text-small text-note">
            No sources yet. Upload files, add a web URL, write a note, or connect a GitHub repository.
          </p>
        ) : (
          <ul className="border-t border-line">
            {effectiveSources.map((src) => {
              const fileDoc = src.document_id ? fileDocById.get(src.document_id) : undefined;
              const isBusy = src.status === 'queued' || src.status === 'syncing';
              const indexProgress = src.kind === 'file' && src.status === 'syncing'
                ? describeIndexProgress(src.config?.index_progress)
                : null;
              return (
                <li
                  key={src.id}
                  className="workspace-list-row min-h-11 justify-between gap-2 px-2.5 py-2"
                >
                  <div className="flex min-w-0 items-center gap-3">
                    <span className="workspace-row-glyph">{sourceIcon(src.kind)}</span>
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <p className="truncate text-small font-medium text-ink" title={src.title}>
                          {src.title}
                        </p>
                        {(Boolean(src.config?.ocr_used) || Boolean(fileDoc?.ocr_used)) && <Tag>OCR</Tag>}
                        {src.kind === 'file' && src.status === 'ready' && <Tag>Ready</Tag>}
                        {src.status === 'queued' && <Tag>Queued</Tag>}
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
                              <Loader2 className="mr-1 inline size-3 animate-spin" />
                            )}
                            {src.kind === 'file' ? indexProgress?.label ?? 'Indexing…' : 'Syncing'}
                            {indexProgress?.percent != null && ` ${indexProgress.percent}%`}
                          </Tag>
                        )}
                        {src.status === 'error' && <Tag tone="warning">Error</Tag>}
                        {src.status === 'disconnected' && <Tag tone="warning">Disconnected</Tag>}
                      </div>
                      <p className="meta text-caption text-note">
                        {sourceSubtitle(src, fileDoc)}
                      </p>
                      {src.error_message && (
                        <p className="mt-0.5 text-caption text-danger">{src.error_message}</p>
                      )}
                      {Array.isArray(src.config?.ocr_warnings) && src.config.ocr_warnings.length > 0 && (
                        <p className="mt-0.5 text-caption text-muted">{String(src.config.ocr_warnings[0])}</p>
                      )}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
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
                    {(src.kind === 'url' || src.kind === 'github_repo') && (
                      <IconButton
                        size="sm"
                        disabled={isBusy || src.status === 'disconnected' || syncSource.isPending}
                        onClick={() =>
                          syncSource.mutate(src.id, {
                            onSuccess: () => toast.success(`Syncing ${src.title}…`),
                            onError: (err) => toast.error(err.message || 'Could not start sync.'),
                          })
                        }
                        title="Re-sync source"
                        label={`Re-sync ${src.title}`}
                      >
                        <RefreshCw className={cn(isBusy && 'animate-spin')} />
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
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {dialog?.kind === 'url' && <UrlSourceDialog {...dialogProps} />}
      {dialog?.kind === 'note' && <NoteSourceDialog {...dialogProps} editingNote={dialog.note} />}
      {dialog?.kind === 'github' && <GitHubSourceDialog {...dialogProps} />}

      <ConfirmDialog
        open={Boolean(removeTarget)}
        onClose={() => setRemoveTarget(null)}
        onConfirm={confirmRemove}
        busy={deleteSource.isPending || deleteFile.isPending}
        title={`Remove ${removeTarget?.title}?`}
        description="Chats in this Space will no longer be able to search or cite this source."
        confirmLabel="Remove source"
      />
    </div>
  );
};
