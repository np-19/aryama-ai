import { useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import {
  Brain,
  Check,
  FileText,
  FolderOpen,
  Loader2,
  MessageSquare,
  Pencil,
  Plus,
  Trash2,
  Upload,
  X
} from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '../ui/Button';
import { Modal } from '../ui/Modal';
import { Skeleton } from '../ui/Skeleton';
import { ToggleSwitch } from '../ui/ToggleSwitch';
import { ChatComposer } from '../chat/ChatComposer';
import { SpaceMemoryModal } from './SpaceMemoryModal';
import { useUIStore } from '../../store/useUIStore';
import {
  useSpaceDetail,
  useUpdateSpace,
  useDeleteSpace,
  useDeleteSpaceFile
} from '../../hooks/useSpaces';
import { useMemories, useMemoryConflicts } from '../../hooks/useMemories';
import { useDeleteSession } from '../../hooks/useSessions';
import { uploadWithProgress } from '../../lib/api';
import { DOC_ACCEPT } from '../../lib/constants';
import { formatBytes, formatRelative } from '../../lib/format';
import { cn } from '../../lib/cn';

export const SpaceView = () => {
  const { spaceId } = useParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const spaceQuery = useSpaceDetail(spaceId);
  const updateSpace = useUpdateSpace(spaceId);
  const deleteSpace = useDeleteSpace();
  const deleteFile = useDeleteSpaceFile(spaceId);
  const deleteSession = useDeleteSession();

  const requestComposerFocus = useUIStore((state) => state.requestComposerFocus);
  const fileInputRef = useRef(null);
  const [dragging, setDragging] = useState(false);
  const [uploadQueue, setUploadQueue] = useState([]);
  const [editing, setEditing] = useState(false);
  const [editName, setEditName] = useState('');
  const [editDesc, setEditDesc] = useState('');
  const [editInst, setEditInst] = useState('');
  const [editAlwaysKb, setEditAlwaysKb] = useState(true);
  const [editStrictKb, setEditStrictKb] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(null);
  const [memoryModalOpen, setMemoryModalOpen] = useState(false);
  const [confirmChatId, setConfirmChatId] = useState(null);

  const spaceMemoriesQuery = useMemories({ spaceId, scope: 'space', enabled: Boolean(spaceId) });
  const spaceConflictsQuery = useMemoryConflicts({ spaceId, enabled: Boolean(spaceId) });
  const spaceMemoriesCount = (spaceMemoriesQuery.data || []).length;
  const spaceConflictsCount = (spaceConflictsQuery.data || []).length;

  useEffect(() => {
    if (!confirmChatId) return undefined;
    const timer = window.setTimeout(() => setConfirmChatId(null), 4000);
    return () => window.clearTimeout(timer);
  }, [confirmChatId]);

  const data = spaceQuery.data;
  const space = data?.space;
  const files = data?.files || [];
  const sessions = data?.sessions || [];

  const startEdit = () => {
    if (!space) return;
    setEditName(space.name || '');
    setEditDesc(space.description || '');
    setEditInst(space.system_instruction || '');
    setEditAlwaysKb(space.always_search_kb ?? true);
    setEditStrictKb(space.strict_kb_only ?? false);
    setEditing(true);
  };

  const saveEdit = (e) => {
    e.preventDefault();
    if (!editName.trim()) return;
    const finalAlways = editStrictKb ? true : editAlwaysKb;
    updateSpace.mutate(
      {
        name: editName.trim(),
        description: editDesc.trim(),
        system_instruction: editInst.trim(),
        always_search_kb: finalAlways,
        strict_kb_only: editStrictKb
      },
      {
        onSuccess: () => {
          toast.success('Space updated.');
          setEditing(false);
        },
        onError: (err) => toast.error(err?.message || 'Failed to update Space.')
      }
    );
  };

  const handleConfirmDelete = () => {
    if (!confirmDelete) return;
    if (confirmDelete.type === 'space' && space) {
      deleteSpace.mutate(space.id, {
        onSuccess: () => {
          toast.success(`Space "${space.name}" deleted.`);
          setConfirmDelete(null);
          navigate('/');
        },
        onError: (err) => toast.error(err?.message || 'Failed to delete Space.')
      });
    } else if (confirmDelete.type === 'file' && confirmDelete.doc) {
      deleteFile.mutate(confirmDelete.doc.id, {
        onSuccess: () => {
          toast.success(`Removed "${confirmDelete.doc.filename}".`);
          setConfirmDelete(null);
        },
        onError: (err) => toast.error(err?.message || 'Failed to remove file.')
      });
    }
  };

  const isUploading = uploadQueue.some((u) => u.status === 'queued' || u.status === 'uploading' || u.status === 'indexing');

  const updateQueueItem = (id, patch) => {
    setUploadQueue((prev) => prev.map((item) => (item.id === id ? { ...item, ...patch } : item)));
  };

  const handleUpload = async (fileList) => {
    const incoming = Array.isArray(fileList) ? fileList : fileList ? [fileList] : [];
    const valid = incoming.filter(Boolean);
    if (valid.length === 0) return;
    if (valid.length > 10) {
      toast.error('You can upload up to 10 files at a time.');
      return;
    }

    const batchItems = valid.map((file, idx) => ({
      id: `${Date.now()}-${idx}-${file.name}`,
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
          const form = new FormData();
          form.append('files', current.file);
          await uploadWithProgress(`/api/spaces/${spaceId}/files`, form, {
            onProgress: ({ percent }) => {
              updateQueueItem(current.id, {
                status: percent >= 100 ? 'indexing' : 'uploading',
                percent
              });
            }
          });
          succeeded += 1;
          updateQueueItem(current.id, { status: 'done', percent: 100 });
          queryClient.invalidateQueries({ queryKey: ['spaces'] });
          queryClient.invalidateQueries({ queryKey: ['space', spaceId] });
        } catch (err) {
          failed += 1;
          updateQueueItem(current.id, {
            status: 'error',
            error: err?.message || 'Upload failed'
          });
        }
      }
    };

    await Promise.all([worker(), worker()]);

    if (succeeded > 0 && failed === 0) {
      toast.success(
        succeeded === 1
          ? `Indexed "${batchItems[0].name}" into ${space?.name || 'Space'}.`
          : `Indexed ${succeeded} files into ${space?.name || 'Space'}.`
      );
    } else if (succeeded > 0 && failed > 0) {
      toast.warning(`Indexed ${succeeded} file(s); ${failed} failed.`);
    } else if (failed > 0) {
      toast.error(`Failed to index ${failed} file(s).`);
    }

    window.setTimeout(() => {
      setUploadQueue((prev) => prev.filter((item) => item.status !== 'done'));
    }, 2500);
  };

  const handleStartChat = (text, attachments = []) => {
    navigate(`/s/${spaceId}/chat`, {
      state: {
        spaceId,
        spaceName: space?.name || 'Space',
        initialPrompt: text,
        initialAttachments: Array.isArray(attachments) ? attachments : []
      }
    });
    return true;
  };

  if (spaceQuery.isLoading) {
    return (
      <div className="mx-auto w-[92%] sm:w-[88%] max-w-[1120px] flex-1 space-y-6 py-6">
        <Skeleton className="h-8 w-56" />
        <Skeleton className="h-24 w-full" />
        <Skeleton className="h-44 w-full" />
      </div>
    );
  }

  if (spaceQuery.isError || !space) {
    return (
      <div className="flex flex-1 items-center justify-center p-6">
        <div className="w-full max-w-md border border-line bg-panel p-6">
          <p className="label">Space unavailable</p>
          <h2 className="mt-2 text-title font-semibold text-ink">
            Could not load this Space.
          </h2>
          <Button variant="primary" size="sm" className="mt-4" onClick={() => navigate('/')}>
            Return to workspace
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto py-6">
        <div className="mx-auto w-[92%] sm:w-[88%] max-w-[1120px] space-y-6">
          {/* Space Header */}
          <section className="border border-line bg-panel p-5">
            {editing ? (
              <form onSubmit={saveEdit} className="space-y-3">
                <div>
                  <label className="label block">Space Name</label>
                  <input
                    type="text"
                    value={editName}
                    onChange={(e) => setEditName(e.target.value)}
                    maxLength={120}
                    className="mt-1 w-full border border-line-strong bg-raised px-3 py-1.5 text-body font-semibold text-ink focus:border-ink focus:outline-none"
                  />
                </div>
                <div>
                  <label className="label block">Description</label>
                  <input
                    type="text"
                    value={editDesc}
                    onChange={(e) => setEditDesc(e.target.value)}
                    placeholder="Short description..."
                    maxLength={1000}
                    className="mt-1 w-full border border-line bg-raised px-3 py-1.5 text-small text-ink focus:border-ink focus:outline-none"
                  />
                </div>
                <div>
                  <label className="label block">Custom Instructions</label>
                  <textarea
                    rows={3}
                    value={editInst}
                    onChange={(e) => setEditInst(e.target.value)}
                    placeholder="Instructions automatically applied to every chat in this Space..."
                    maxLength={6000}
                    className="mt-1 w-full resize-none border border-line bg-raised px-3 py-2 text-small leading-5 text-ink focus:border-ink focus:outline-none"
                  />
                </div>
                <div className="divide-y divide-line border border-line bg-raised px-3 py-1">
                  <ToggleSwitch
                    id={`edit-always-kb-${space.id}`}
                    checked={editAlwaysKb}
                    onChange={(val) => {
                      setEditAlwaysKb(val);
                      if (!val) setEditStrictKb(false);
                    }}
                    label="Always search KB first"
                    description="Pre-retrieve matching passages from Space files before answering."
                  />
                  <ToggleSwitch
                    id={`edit-strict-kb-${space.id}`}
                    checked={editStrictKb}
                    onChange={(val) => {
                      setEditStrictKb(val);
                      if (val) setEditAlwaysKb(true);
                    }}
                    label="Only use KB files"
                    description="Disable web search and restrict answers strictly to uploaded files."
                  />
                </div>
                <div className="flex justify-end gap-2 pt-1">
                  <Button variant="ghost" size="sm" onClick={() => setEditing(false)}>
                    <X className="size-3.5" />
                    Cancel
                  </Button>
                  <Button type="submit" variant="primary" size="sm" disabled={!editName.trim() || updateSpace.isPending}>
                    <Check className="size-3.5" />
                    {updateSpace.isPending ? 'Saving...' : 'Save'}
                  </Button>
                </div>
              </form>
            ) : (
              <div>
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <FolderOpen className="size-4 text-muted" />
                      <span className="label">Space</span>
                    </div>
                    <h1 className="mt-1.5 text-heading font-semibold tracking-[-0.02em] text-ink">
                      {space.name}
                    </h1>
                    {space.description && (
                      <p className="mt-1 text-small leading-5 text-muted">{space.description}</p>
                    )}
                  </div>
                  <div className="flex flex-wrap shrink-0 items-center gap-1.5">
                    <Button
                      variant="primary"
                      size="sm"
                      onClick={() => {
                        navigate(`/s/${spaceId}/chat`);
                        requestComposerFocus();
                      }}
                    >
                      <Plus className="size-3.5" />
                      New chat
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => setMemoryModalOpen(true)}
                      title="Manage Project Memory for this Space"
                    >
                      <Brain className="size-3.5" />
                      <span>Memory</span>
                      {spaceMemoriesCount > 0 && (
                        <span className="font-mono text-caption text-muted">
                          ({spaceMemoriesCount})
                        </span>
                      )}
                      {spaceConflictsCount > 0 && (
                        <span
                          className="size-1.5 rounded-full bg-warning"
                          title={`${spaceConflictsCount} unresolved memory conflict(s)`}
                        />
                      )}
                    </Button>
                    <Button variant="outline" size="sm" onClick={startEdit}>
                      <Pencil className="size-3" />
                      Edit
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      onClick={() => setConfirmDelete({ type: 'space' })}
                      disabled={deleteSpace.isPending}
                      title="Delete Space"
                      className="text-muted hover:text-danger"
                    >
                      <Trash2 className="size-3.5" />
                    </Button>
                  </div>
                </div>

                {space.system_instruction && (
                  <div className="mt-4 border-t border-line pt-3">
                    <span className="label block">Custom Instructions</span>
                    <p className="mt-1 whitespace-pre-wrap text-small leading-5 text-muted">
                      {space.system_instruction}
                    </p>
                  </div>
                )}
              </div>
            )}
          </section>

          {/* Space Files (Scoped Knowledge Base) & Chats Grid */}
          <div className="grid gap-6 md:grid-cols-2">
            {/* Space Files */}
            <section className="border border-line bg-panel p-4">
              <div className="flex items-center justify-between border-b border-line pb-2.5">
                <span className="label">Space Knowledge Base</span>
                <span className="meta">{String(files.length).padStart(2, '0')}</span>
              </div>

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
                  'mt-3 flex flex-col items-center border border-dashed px-3 py-4 text-center transition-colors',
                  dragging ? 'border-ink bg-hover' : 'border-line-strong bg-raised'
                )}
              >
                <Upload className="size-4 text-muted" />
                <p className="mt-1.5 text-small font-medium text-ink">
                  Add files to this Space (up to 10 at once)
                </p>
                <p className="meta mt-0.5 text-caption text-note">
                  Indexed only for chats inside {space.name}
                </p>
                <Button
                  variant="outline"
                  size="sm"
                  className="mt-2.5"
                  disabled={isUploading}
                  onClick={() => fileInputRef.current?.click()}
                >
                  {isUploading ? 'Uploading & Indexing...' : 'Select Files'}
                </Button>
              </div>

              {uploadQueue.length > 0 && (
                <div className="mt-3 space-y-2 border border-line bg-raised p-2.5">
                  <div className="flex items-center justify-between">
                    <span className="label text-caption">Upload Progress</span>
                    <span className="font-mono text-caption text-note">
                      {uploadQueue.filter((i) => i.status === 'done').length} / {uploadQueue.length}
                    </span>
                  </div>
                  <div className="space-y-2">
                    {uploadQueue.map((item) => (
                      <div key={item.id} className="border border-line bg-panel px-2.5 py-2">
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex min-w-0 items-center gap-1.5">
                            {(item.status === 'uploading' || item.status === 'indexing') && (
                              <Loader2 className="size-3 shrink-0 animate-spin text-ink" />
                            )}
                            {item.status === 'done' && (
                              <Check className="size-3 shrink-0 text-emerald-500" />
                            )}
                            <span className="truncate text-small font-medium text-ink" title={item.name}>
                              {item.name}
                            </span>
                          </div>
                          <span className="shrink-0 font-mono text-caption text-muted">
                            {item.status === 'queued' && `Queued · ${formatBytes(item.size)}`}
                            {item.status === 'uploading' && `Uploading ${item.percent}%`}
                            {item.status === 'indexing' && 'Embedding chunks...'}
                            {item.status === 'done' && 'Indexed'}
                            {item.status === 'error' && (
                              <button
                                type="button"
                                onClick={() => setUploadQueue((prev) => prev.filter((u) => u.id !== item.id))}
                                className="text-danger hover:underline"
                                title={item.error || 'Dismiss'}
                              >
                                Failed · Dismiss
                              </button>
                            )}
                          </span>
                        </div>
                        <div className="mt-1.5 h-1 w-full overflow-hidden border border-line bg-raised">
                          <div
                            className={cn(
                              'h-full transition-all duration-200',
                              item.status === 'error'
                                ? 'bg-danger'
                                : item.status === 'indexing'
                                  ? 'w-full animate-pulse bg-ink'
                                  : 'bg-ink'
                            )}
                            style={
                              item.status === 'indexing'
                                ? undefined
                                : { width: `${item.status === 'error' ? 100 : item.percent}%` }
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
                  No files indexed in this Space yet.
                </p>
              ) : (
                <div className="mt-3 divide-y divide-line border border-line">
                  {files.map((doc) => (
                    <div
                      key={doc.id}
                      className="flex items-center justify-between gap-2 bg-raised/50 px-3 py-2"
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        <FileText className="size-3.5 shrink-0 text-muted" />
                        <div className="min-w-0">
                          <p className="truncate text-small font-medium text-ink" title={doc.filename}>
                            {doc.filename}
                          </p>
                          <p className="meta text-caption text-note">
                            {doc.total_pages} {doc.total_pages === 1 ? 'pg' : 'pgs'} · {doc.chunks_count} chunks
                          </p>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => setConfirmDelete({ type: 'file', doc })}
                        disabled={deleteFile.isPending}
                        className="shrink-0 p-1 text-note hover:text-danger"
                        title="Remove file from Space"
                      >
                        <Trash2 className="size-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </section>

            {/* Space Chats */}
            <section className="border border-line bg-panel p-4">
              <div className="flex items-center justify-between border-b border-line pb-2.5">
                <span className="label">Chats in this Space</span>
                <span className="meta">{String(sessions.length).padStart(2, '0')}</span>
              </div>

              {sessions.length === 0 ? (
                <div className="py-10 text-center">
                  <MessageSquare className="mx-auto size-4 text-note" />
                  <p className="mt-2 text-small text-muted">No chats yet.</p>
                  <p className="mt-1 text-small text-note">
                    Use the composer below to start a conversation scoped to this Space.
                  </p>
                </div>
              ) : (
                <div className="mt-3 divide-y divide-line border border-line">
                  {sessions.map((s) => {
                    const isConfirming = confirmChatId === s.id;
                    return (
                      <div
                        key={s.id}
                        className="group flex w-full items-center justify-between gap-2 bg-raised/40 px-3 py-2.5 transition-colors hover:bg-hover"
                      >
                        <button
                          type="button"
                          onClick={() => navigate(`/c/${s.id}`)}
                          className="flex min-w-0 flex-1 items-center justify-between gap-3 text-left"
                        >
                          <span className="truncate text-small font-medium text-ink">
                            {s.title || 'Untitled session'}
                          </span>
                          <span className="meta shrink-0 text-caption text-note">
                            {formatRelative(s.updated_at || s.created_at)}
                          </span>
                        </button>
                        {isConfirming ? (
                          <div className="flex shrink-0 items-center gap-1">
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setConfirmChatId(null);
                                deleteSession.mutate(s.id, {
                                  onSuccess: () => toast.success('Chat deleted and unshared session memories cleared'),
                                  onError: (err) => toast.error(err?.message || 'Failed to delete session')
                                });
                              }}
                              disabled={deleteSession.isPending}
                              title="Confirm delete chat"
                              aria-label="Confirm delete chat"
                              className="flex size-6 items-center justify-center border border-danger/40 bg-danger/10 text-danger hover:bg-danger hover:text-white transition-colors"
                            >
                              <Check className="size-3" />
                            </button>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setConfirmChatId(null);
                              }}
                              title="Cancel delete"
                              aria-label="Cancel delete"
                              className="flex size-6 items-center justify-center border border-line text-muted hover:text-ink transition-colors"
                            >
                              <X className="size-3" />
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setConfirmChatId(s.id);
                            }}
                            disabled={deleteSession.isPending}
                            title="Delete chat"
                            aria-label={`Delete ${s.title || 'chat'}`}
                            className="shrink-0 p-1 text-note opacity-100 transition-opacity hover:text-danger md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100"
                          >
                            <Trash2 className="size-3.5" />
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          </div>
        </div>
      </div>

      <ChatComposer onSend={handleStartChat} />

      <SpaceMemoryModal
        open={memoryModalOpen}
        onClose={() => setMemoryModalOpen(false)}
        space={space}
      />

      <Modal
        open={Boolean(confirmDelete)}
        onClose={() => setConfirmDelete(null)}
        ariaLabel={confirmDelete?.type === 'space' ? 'Confirm delete Space' : 'Confirm remove file'}
        className="max-w-sm p-5"
      >
        <p className="label">Confirm deletion</p>
        <h3 className="mt-2 text-title font-semibold text-ink">
          {confirmDelete?.type === 'space'
            ? `Delete "${space.name}"?`
            : `Remove "${confirmDelete?.doc?.filename}"?`}
        </h3>
        <p className="mt-1.5 text-small leading-5 text-muted">
          {confirmDelete?.type === 'space'
            ? 'This permanently deletes the Space, its indexed files, and all chats inside it.'
            : 'This removes the file and its indexed chunks from this Space.'}
        </p>
        <div className="mt-5 flex justify-end gap-2">
          <Button variant="ghost" size="sm" onClick={() => setConfirmDelete(null)}>
            Cancel
          </Button>
          <Button
            variant="primary"
            size="sm"
            onClick={handleConfirmDelete}
            disabled={deleteSpace.isPending || deleteFile.isPending}
            className="bg-danger text-white hover:bg-danger/90"
          >
            {deleteSpace.isPending || deleteFile.isPending ? 'Deleting...' : 'Delete'}
          </Button>
        </div>
      </Modal>
    </div>
  );
};
