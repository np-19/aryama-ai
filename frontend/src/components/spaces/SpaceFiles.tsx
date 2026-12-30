import { useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Check, FileText, Loader2, Trash2, Upload } from 'lucide-react';
import { toast } from 'sonner';
import { useDeleteSpaceFile } from '../../hooks/useSpaces';
import { uploadSpaceFile } from '../../lib/spaceUpload';
import { cn } from '../../lib/cn';
import { DOC_ACCEPT, MAX_SPACE_FILE_BYTES, SPACE_FILE_SIZE_ERROR } from '../../lib/constants';
import { formatBytes } from '../../lib/format';
import { createId } from '../../lib/messages';
import { Button } from '../ui/Button';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { IconButton } from '../ui/IconButton';
import type { Space, SpaceDocument } from '../../types/api';

interface SpaceFileItem extends SpaceDocument {
  total_pages?: number;
}

type UploadStatus = 'queued' | 'uploading' | 'indexing' | 'done' | 'error';

interface UploadQueueItem {
  id: string;
  file: File;
  name: string;
  size: number;
  status: UploadStatus;
  percent: number;
  indexProgress?: { label: string; percent: number | null };
  error: string | null;
}

export interface SpaceFilesProps {
  space: Space;
  files: SpaceFileItem[];
  hidden?: boolean;
}

export const SpaceFiles = ({ space, files, hidden }: SpaceFilesProps) => {
  const { id: spaceId } = space;
  const queryClient = useQueryClient();
  const deleteFile = useDeleteSpaceFile(spaceId);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [dragging, setDragging] = useState(false);
  const [uploadQueue, setUploadQueue] = useState<UploadQueueItem[]>([]);
  const [documentToRemove, setDocumentToRemove] = useState<SpaceFileItem | null>(null);

  const removeFile = () => {
    if (!documentToRemove) return;
    deleteFile.mutate(documentToRemove.id, {
      onSuccess: () => {
        toast.success(`Removed ${documentToRemove.filename}.`);
        setDocumentToRemove(null);
      },
      onError: (error: unknown) => {
        const message = error instanceof Error ? error.message : '';
        toast.error(message || 'Could not remove the file.');
      },
    });
  };

  const isUploading = uploadQueue.some((u) => u.status === 'queued' || u.status === 'uploading' || u.status === 'indexing');

  const updateQueueItem = (id: string, patch: Partial<UploadQueueItem>) => {
    setUploadQueue((prev) => prev.map((item) => (item.id === id ? { ...item, ...patch } : item)));
  };

  const handleUpload = async (fileList: File[] | File | null | undefined) => {
    const incoming = Array.isArray(fileList) ? fileList : fileList ? [fileList] : [];
    const valid = incoming.filter(Boolean);
    if (valid.length === 0) return;
    if (valid.length > 10) {
      toast.error('You can upload up to 10 files at a time.');
      return;
    }

    const batchItems: UploadQueueItem[] = valid.map((file) => ({
      id: createId(),
      file,
      name: file.name,
      size: file.size,
      status: 'queued',
      percent: 0,
      error: null
    }));

    setUploadQueue((prev) => [...prev.filter((i) => i.status !== 'done'), ...batchItems]);

    let succeeded = 0;
    let failed = 0;
    let cursor = 0;

    const worker = async () => {
      while (cursor < batchItems.length) {
        const current = batchItems[cursor];
        cursor += 1;
        updateQueueItem(current.id, { status: 'uploading', percent: 0 });
        try {
          if (current.size > MAX_SPACE_FILE_BYTES) throw new Error(SPACE_FILE_SIZE_ERROR);
          await uploadSpaceFile(
            spaceId,
            current.id,
            current.file,
            ({ percent }) => updateQueueItem(current.id, {
              status: percent >= 100 ? 'indexing' : 'uploading',
              percent,
            }),
            (label, percent) => updateQueueItem(current.id, {
              status: 'indexing',
              indexProgress: { label, percent },
            }),
          );
          succeeded += 1;
          updateQueueItem(current.id, { status: 'done', percent: 100 });
        } catch (err: unknown) {
          failed += 1;
          const message = err instanceof Error ? err.message : '';
          updateQueueItem(current.id, {
            status: 'error',
            error: message || 'Upload failed'
          });
        }
      }
    };

    await Promise.all([worker(), worker()]);

    if (succeeded > 0 || failed > 0) {
      queryClient.invalidateQueries({ queryKey: ['space', spaceId] });
      queryClient.invalidateQueries({ queryKey: ['spaces'] });
    }

    if (succeeded > 0 && failed === 0) {
      toast.success(
        succeeded === 1
          ? `Added ${batchItems[0].name} to ${space?.name || 'the Space'}.`
          : `Added ${succeeded} files to ${space?.name || 'the Space'}.`
      );
    } else if (succeeded > 0 && failed > 0) {
      toast.warning(`Added ${succeeded} of ${succeeded + failed} files. ${failed} failed.`);
    } else if (failed > 0) {
      toast.error(failed === 1 ? 'Could not add the file.' : `Could not add ${failed} files.`);
    }

    const batchIds = new Set(batchItems.map(({ id }) => id));
    window.setTimeout(() => {
      setUploadQueue((prev) => prev.filter((item) => item.status !== 'done' || !batchIds.has(item.id)));
    }, 2500);
  };

  return (
    <div hidden={hidden}>
      <div>
        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept={DOC_ACCEPT}
          className="hidden"
          onChange={(e) => {
            handleUpload(Array.from(e.target.files || []));
            e.target.value = '';
          }}
        />

        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragging(false);
            handleUpload(Array.from(e.dataTransfer.files || []));
          }}
          className={cn(
            'flex flex-col items-center rounded-surface border border-dashed px-4 py-6 text-center transition-colors',
            dragging ? 'border-accent bg-accent-tint' : 'border-line-strong bg-canvas'
          )}
        >
          <Upload className="size-4 text-muted" />
          <p className="mt-1.5 text-small font-medium text-ink">
            Drop files here, up to 10 at once
          </p>
          <p className="mt-0.5 text-small text-muted">Up to 150 MiB per file. Files are available to chats in this Space.</p>
          <Button
            variant="outline"
            size="sm"
            className="mt-2.5"
            disabled={isUploading}
            onClick={() => fileInputRef.current?.click()}
          >
            {isUploading ? 'Adding files…' : 'Choose files'}
          </Button>
        </div>

        {uploadQueue.length > 0 && (
          <div className="workspace-card mt-4 space-y-2 p-3" aria-live="polite">
            <div className="flex items-center justify-between">
              <span className="text-small font-semibold">File uploads</span>
              <span className="font-mono text-caption text-note">
                {uploadQueue.filter((i) => i.status === 'done').length} / {uploadQueue.length}
              </span>
            </div>
            <div className="space-y-2">
              {uploadQueue.map((item) => (
                <div key={item.id} className="rounded-bench border border-line bg-panel px-2.5 py-2">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-1.5">
                      {(item.status === 'uploading' || item.status === 'indexing') && (
                        <Loader2 className="size-3 shrink-0 animate-spin text-ink" />
                      )}
                      {item.status === 'done' && (
                        <Check className="size-3 shrink-0 text-accent" />
                      )}
                      <span className="truncate text-small font-medium text-ink" title={item.name}>
                        {item.name}
                      </span>
                    </div>
                    <span className="shrink-0 font-mono text-caption text-muted">
                      {item.status === 'queued' && `Queued · ${formatBytes(item.size)}`}
                      {item.status === 'uploading' && `Uploading ${item.percent}%`}
                      {item.status === 'indexing' && (item.indexProgress
                        ? `${item.indexProgress.label}${item.indexProgress.percent == null ? '…' : ` ${item.indexProgress.percent}%`}`
                        : 'Processing…')}
                      {item.status === 'done' && 'Added'}
                      {item.status === 'error' && (
                        <Button
                          variant="danger"
                          size="mini"
                          mono
                          onClick={() => setUploadQueue((prev) => prev.filter((u) => u.id !== item.id))}
                          title={item.error || 'Dismiss'}
                        >
                          Failed · Dismiss
                        </Button>
                      )}
                    </span>
                  </div>
                  <div className="mt-1.5 h-1 w-full overflow-hidden border border-line bg-raised">
                    <div
                      className={cn(
                        'h-full w-full origin-left transition-transform',
                        item.status === 'error'
                          ? 'bg-danger'
                          : item.status === 'indexing' && item.indexProgress?.percent == null
                            ? 'animate-pulse bg-ink'
                            : 'bg-ink'
                      )}
                      style={
                        item.status === 'indexing' && item.indexProgress?.percent == null
                          ? undefined
                          : { scale: `${item.status === 'error' ? 1 : (item.status === 'indexing' ? item.indexProgress?.percent ?? 0 : item.percent) / 100} 1` }
                      }
                    />
                  </div>
                  {item.error && (
                    <p className="mt-1 text-caption text-danger">{item.error}</p>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}

        {files.length === 0 ? (
          <p className="mt-4 text-center text-small text-note">
            No files yet.
          </p>
        ) : (
          <ul className="mt-4 border-t border-line">
            {files.map((doc) => (
              <li
                key={doc.id}
                className="workspace-list-row min-h-11 justify-between gap-2 px-2.5 py-1.5"
              >
                <div className="flex min-w-0 items-center gap-3">
                  <span className="workspace-row-glyph"><FileText aria-hidden="true" /></span>
                  <div className="min-w-0">
                    <p className="truncate text-small font-medium text-ink" title={doc.filename}>
                      {doc.filename}
                    </p>
                    <p className="meta text-caption text-note">
                      {doc.total_pages} {doc.total_pages === 1 ? 'page' : 'pages'}
                    </p>
                  </div>
                </div>
                <IconButton size="sm" variant="danger"
                  onClick={() => setDocumentToRemove(doc)}
                  disabled={deleteFile.isPending}
                  title="Remove file"
                  label={`Remove ${doc.filename}`}
                >
                  <Trash2 />
                </IconButton>
              </li>
            ))}
          </ul>
        )}
      </div>
      <ConfirmDialog
        open={Boolean(documentToRemove)}
        onClose={() => setDocumentToRemove(null)}
        onConfirm={removeFile}
        busy={deleteFile.isPending}
        title={`Remove ${documentToRemove?.filename}?`}
        description="Chats in this Space will no longer be able to use this file."
        confirmLabel="Remove file"
      />
    </div>
  );
};
