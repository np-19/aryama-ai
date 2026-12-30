import { useRef, useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  Check,
  FileText,
  Github,
  Globe,
  Loader2,
  Pencil,
  RefreshCw,
  StickyNote,
  Trash2,
  Upload,
} from 'lucide-react';
import { toast } from 'sonner';
import {
  useCreateSpaceSource,
  useDeleteSpaceFile,
  useDeleteSpaceSource,
  useSyncSpaceSource,
  useUpdateSpaceSource,
} from '../../hooks/useSpaces';
import {
  useConnections,
  useGitHubBranches,
  useGitHubRepos,
  useStartGitHubConnect,
} from '../../hooks/useConnections';
import { describeIndexProgress, uploadSpaceFile } from '../../lib/spaceUpload';
import { cn } from '../../lib/cn';
import { DOC_ACCEPT, MAX_SPACE_FILE_BYTES, SPACE_FILE_SIZE_ERROR } from '../../lib/constants';
import { formatBytes, formatRelative, pluralize } from '../../lib/format';
import { createId } from '../../lib/messages';
import { SettingsRow } from '../settings/SettingsRow';
import { Button } from '../ui/Button';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { DialogHeader } from '../ui/DialogHeader';
import { Input, SearchField, Select, Textarea } from '../ui/Field';
import { IconButton } from '../ui/IconButton';
import { Modal } from '../ui/Modal';
import { SegmentedControl } from '../ui/SegmentedControl';
import { Tag } from '../ui/Tag';
import { ToggleSwitch } from '../ui/ToggleSwitch';
import type { Space, SpaceDocument, SpaceSource } from '../../types/api';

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

type AddModalMode = 'url' | 'note' | 'github' | null;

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
    return [ext || null, pages && (src.status === 'ready' || pages > 1) ? pluralize(pages, 'page') : null].filter(Boolean).join(' · ');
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
  const queryClient = useQueryClient();
  const deleteFile = useDeleteSpaceFile(spaceId);
  const createSource = useCreateSpaceSource(spaceId);
  const updateSource = useUpdateSpaceSource(spaceId);
  const syncSource = useSyncSpaceSource(spaceId);
  const deleteSource = useDeleteSpaceSource(spaceId);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const urlInputRef = useRef<HTMLInputElement | null>(null);
  const noteTitleRef = useRef<HTMLInputElement | null>(null);
  const ghPublicUrlRef = useRef<HTMLInputElement | null>(null);
  const [dragging, setDragging] = useState(false);
  const [uploadQueue, setUploadQueue] = useState<UploadQueueItem[]>([]);
  const [removeTarget, setRemoveTarget] = useState<SpaceSource | null>(null);
  const [modalMode, setModalMode] = useState<AddModalMode>(null);

  const isSourceSubmitting = createSource.isPending || updateSource.isPending;
  const closeModal = () => {
    if (!isSourceSubmitting) setModalMode(null);
  };

  // URL form state
  const [urlValue, setUrlValue] = useState('');
  const [urlTitle, setUrlTitle] = useState('');
  const [urlCrawlMode, setUrlCrawlMode] = useState<'page' | 'docs_prefix'>('page');

  // Note form state
  const [editingNote, setEditingNote] = useState<SpaceSource | null>(null);
  const [noteTitle, setNoteTitle] = useState('');
  const [noteContent, setNoteContent] = useState('');

  // GitHub form state
  const [ghTab, setGhTab] = useState<'connected' | 'public'>('connected');
  const [ghFilter, setGhFilter] = useState('');
  const [selectedRepo, setSelectedRepo] = useState<{
    owner: string;
    repo: string;
    default_branch: string;
    installation_id?: string;
  } | null>(null);
  const [ghPublicUrl, setGhPublicUrl] = useState('');
  const [ghBranch, setGhBranch] = useState('');
  const [ghPathPrefix, setGhPathPrefix] = useState('');
  const [ghIncludeIssues, setGhIncludeIssues] = useState(false);
  const [ghIncludePrs, setGhIncludePrs] = useState(false);

  const connectionsQuery = useConnections(modalMode === 'github');
  const githubConn = connectionsQuery.data?.connections.find((c) => c.provider === 'github') ?? null;
  const appConfigured = Boolean(connectionsQuery.data?.github_app_configured);
  const startGhConnect = useStartGitHubConnect();
  const reposQuery = useGitHubRepos(modalMode === 'github' && ghTab === 'connected' && Boolean(githubConn));
  const branchesQuery = useGitHubBranches(
    selectedRepo?.owner ?? null,
    selectedRepo?.repo ?? null,
  );

  // Synthesize file sources if backend only returned `files` (e.g., older fixture)
  const fileDocById = new Map(files.map((f) => [f.id, f]));
  const effectiveSources: SpaceSource[] = sources ?? files.map((f) => ({
    id: f.source_id || f.id,
    space_id: spaceId,
    document_id: f.id,
    kind: 'file',
    title: f.filename,
    config: { file_type: f.file_type },
    status: 'ready',
    item_count: 1,
    created_at: f.created_at ?? new Date().toISOString(),
    updated_at: f.created_at ?? new Date().toISOString(),
  }));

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
      error: null,
    }));

    setUploadQueue((prev) => [...prev.filter((i) => i.status !== 'done'), ...batchItems]);

    let succeeded = 0;
    let failed = 0;
    let cursor = 0;

    const worker = async () => {
      while (cursor < batchItems.length) {
        const current = batchItems[cursor]!;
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
          void queryClient.invalidateQueries({ queryKey: ['space', spaceId] });
          updateQueueItem(current.id, { status: 'done', percent: 100 });
        } catch (err: unknown) {
          failed += 1;
          const message = err instanceof Error ? err.message : '';
          updateQueueItem(current.id, { status: 'error', error: message || 'Upload failed' });
        }
      }
    };

    await Promise.all([worker(), worker()]);

    if (succeeded > 0 || failed > 0) {
      void queryClient.invalidateQueries({ queryKey: ['space', spaceId] });
      void queryClient.invalidateQueries({ queryKey: ['spaces'] });
    }

    if (succeeded > 0 && failed === 0) {
      toast.success(
        succeeded === 1
          ? `Added ${batchItems[0]!.name} to ${space?.name || 'the Space'}.`
          : `Added ${succeeded} files to ${space?.name || 'the Space'}.`,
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

  const openNoteModal = (existing?: SpaceSource) => {
    if (existing) {
      setEditingNote(existing);
      setNoteTitle(existing.title);
      setNoteContent(typeof existing.config?.content === 'string' ? existing.config.content : '');
    } else {
      setEditingNote(null);
      setNoteTitle('');
      setNoteContent('');
    }
    setModalMode('note');
  };

  const openUrlModal = () => {
    setUrlValue('');
    setUrlTitle('');
    setUrlCrawlMode('page');
    setModalMode('url');
  };

  const openGitHubModal = () => {
    setSelectedRepo(null);
    setGhFilter('');
    setGhPublicUrl('');
    setGhBranch('');
    setGhPathPrefix('');
    setGhIncludeIssues(false);
    setGhIncludePrs(false);
    setGhTab('connected');
    setModalMode('github');
  };

  const submitUrl = (e: FormEvent) => {
    e.preventDefault();
    createSource.mutate(
      {
        kind: 'url',
        url: urlValue.trim(),
        ...(urlTitle.trim() ? { title: urlTitle.trim() } : {}),
        crawl_mode: urlCrawlMode,
      },
      {
        onSuccess: () => {
          toast.success('URL source queued for indexing.');
          setModalMode(null);
        },
        onError: (err) => toast.error(err.message || 'Could not add URL source.'),
      },
    );
  };

  const submitNote = (e: FormEvent) => {
    e.preventDefault();
    if (editingNote) {
      updateSource.mutate(
        {
          sourceId: editingNote.id,
          body: { title: noteTitle.trim(), content: noteContent },
        },
        {
          onSuccess: () => {
            toast.success('Note updated.');
            setModalMode(null);
          },
          onError: (err) => toast.error(err.message || 'Could not update note.'),
        },
      );
      return;
    }

    createSource.mutate(
      { kind: 'note', title: noteTitle.trim(), content: noteContent },
      {
        onSuccess: () => {
          toast.success('Note added to Space.');
          setModalMode(null);
        },
        onError: (err) => toast.error(err.message || 'Could not add note.'),
      },
    );
  };

  const submitGitHub = (e: FormEvent) => {
    e.preventDefault();
    const payload = ghTab === 'connected' && selectedRepo
      ? {
          kind: 'github_repo' as const,
          connection_id: reposQuery.data?.connection_id ?? githubConn?.id,
          owner: selectedRepo.owner,
          repo: selectedRepo.repo,
          branch: ghBranch.trim() || selectedRepo.default_branch,
          path_prefix: ghPathPrefix.trim(),
          installation_id: selectedRepo.installation_id,
          include_issues: ghIncludeIssues,
          include_prs: ghIncludePrs,
        }
      : {
          kind: 'github_repo' as const,
          url: ghPublicUrl.trim(),
          ...(ghBranch.trim() ? { branch: ghBranch.trim() } : {}),
          ...(ghPathPrefix.trim() ? { path_prefix: ghPathPrefix.trim() } : {}),
          include_issues: ghIncludeIssues,
          include_prs: ghIncludePrs,
        };

    createSource.mutate(payload, {
      onSuccess: () => {
        toast.success('GitHub repository queued for sync.');
        setModalMode(null);
      },
      onError: (err) => toast.error(err.message || 'Could not add GitHub repository.'),
    });
  };

  const handleConnectGitHub = async () => {
    try {
      const res = await startGhConnect.mutateAsync({
        return_to: `/s/${spaceId}?tab=sources`,
        mode: 'oauth',
      });
      if (res?.url) window.location.assign(res.url);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not start GitHub connection.');
    }
  };

  const filteredRepos = (reposQuery.data?.repos ?? []).filter((r) =>
    r.full_name.toLowerCase().includes(ghFilter.trim().toLowerCase()),
  );

  return (
    <div hidden={hidden}>
      <div className="space-y-4">
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" disabled={isUploading} onClick={() => fileInputRef.current?.click()}>
            <Upload className="size-3.5" aria-hidden="true" />
            {isUploading ? 'Adding files…' : 'Upload files'}
          </Button>
          <Button variant="outline" size="sm" onClick={openUrlModal}>
            <Globe className="size-3.5" aria-hidden="true" />
            Add URL
          </Button>
          <Button variant="outline" size="sm" onClick={() => openNoteModal()}>
            <StickyNote className="size-3.5" aria-hidden="true" />
            New note
          </Button>
          <Button variant="outline" size="sm" onClick={openGitHubModal}>
            <Github className="size-3.5" aria-hidden="true" />
            Add GitHub repo
          </Button>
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
            'flex flex-col items-center rounded-surface border border-dashed px-4 py-5 text-center transition-colors',
            dragging ? 'border-accent bg-accent-tint' : 'border-line-strong bg-canvas',
          )}
        >
          <Upload className="size-4 text-muted" />
          <p className="mt-1.5 text-small font-medium text-ink">
            Drop files here, up to 10 at once
          </p>
          <p className="mt-0.5 text-small text-muted">
            Up to 150 MiB per file. Sources are searchable in all chats in this Space.
          </p>
        </div>

        {uploadQueue.length > 0 && (
          <div className="workspace-card space-y-2 p-3" aria-live="polite">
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
                      {item.status === 'done' && <Check className="size-3 shrink-0 text-accent" />}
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
                      {item.status === 'done' && 'Added'}
                      {item.status === 'error' && (
                        <Button
                          variant="danger"
                          size="mini"
                          mono
                          onClick={() => setUploadQueue((prev) => prev.filter((u) => u.id !== item.id))}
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
                        {src.status === 'queued' && <Tag>Queued</Tag>}
                        {src.status === 'syncing' && (
                          <Tag tone="strong">
                            <Loader2 className="mr-1 inline size-3 animate-spin" />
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
                      {indexProgress?.percent != null && (
                        <progress
                          aria-label={`${indexProgress.label} for ${src.title}`}
                          value={indexProgress.percent}
                          max={100}
                          className="mt-1 block h-1.5 w-32 max-w-full accent-accent"
                        />
                      )}
                      {src.error_message && (
                        <p className="mt-0.5 text-caption text-danger">{src.error_message}</p>
                      )}
                      {Array.isArray(src.config?.ocr_warnings) && src.config.ocr_warnings.length > 0 && (
                        <p className="mt-0.5 text-caption text-muted">{String(src.config.ocr_warnings[0])}</p>
                      )}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    {src.kind === 'note' && (
                      <IconButton
                        size="sm"
                        onClick={() => openNoteModal(src)}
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

      {/* Add URL Modal */}
      <Modal
        open={modalMode === 'url'}
        onClose={closeModal}
        initialFocusRef={urlInputRef}
        ariaLabel="Add web URL"
        className="workspace-form-dialog"
      >
        <DialogHeader
          title="Add web URL"
          icon={Globe}
          closeLabel="Close Add web URL dialog"
          onClose={closeModal}
        />
        <form onSubmit={submitUrl} className="workspace-form-dialog-form">
          <div className="workspace-form-dialog-body">
            <p className="workspace-form-intro">
              Fetch a web page or documentation prefix so chats in this Space can search and cite it.
            </p>
            <section className="settings-group" aria-labelledby="source-url-dest-heading">
              <h4 id="source-url-dest-heading">Destination</h4>
              <div className="settings-rows">
                <div className="workspace-field-row">
                  <div className="workspace-field-grid">
                    <div>
                      <label htmlFor="source-url-input" className="workspace-field-label">Page or docs URL</label>
                      <Input
                        ref={urlInputRef}
                        id="source-url-input"
                        type="url"
                        required
                        placeholder="https://docs.example.com/guide"
                        value={urlValue}
                        onChange={(e) => setUrlValue(e.target.value)}
                      />
                    </div>
                    <div>
                      <label htmlFor="source-url-title" className="workspace-field-label">
                        Label <span className="workspace-field-optional">(optional)</span>
                      </label>
                      <Input
                        id="source-url-title"
                        placeholder="API Guide"
                        value={urlTitle}
                        onChange={(e) => setUrlTitle(e.target.value)}
                      />
                    </div>
                  </div>
                </div>
              </div>
            </section>
            <section className="settings-group" aria-labelledby="source-url-index-heading">
              <h4 id="source-url-index-heading">Indexing</h4>
              <div className="settings-rows">
                <SettingsRow
                  title="Crawl scope"
                  titleId="source-url-scope-label"
                  description={
                    urlCrawlMode === 'page'
                      ? 'Indexes only this exact page.'
                      : 'Crawls linked pages under this URL path, up to 15 pages.'
                  }
                >
                  <SegmentedControl
                    ariaLabelledBy="source-url-scope-label"
                    className="workspace-dialog-seg"
                    value={urlCrawlMode}
                    onChange={(v) => setUrlCrawlMode(v === 'docs_prefix' ? 'docs_prefix' : 'page')}
                    options={[
                      { value: 'page', label: 'Single page' },
                      { value: 'docs_prefix', label: 'Docs prefix' },
                    ]}
                  />
                </SettingsRow>
              </div>
            </section>
          </div>
          <footer className="workspace-dialog-footer justify-end!">
            <Button type="button" variant="ghost" onClick={closeModal} disabled={createSource.isPending}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" disabled={createSource.isPending || !urlValue.trim()}>
              {createSource.isPending ? 'Adding…' : 'Add URL'}
            </Button>
          </footer>
        </form>
      </Modal>

      {/* Add / Edit Note Modal */}
      <Modal
        open={modalMode === 'note'}
        onClose={closeModal}
        initialFocusRef={noteTitleRef}
        ariaLabel={editingNote ? 'Edit note' : 'New note'}
        className="workspace-form-dialog"
      >
        <DialogHeader
          title={editingNote ? 'Edit note' : 'New note'}
          icon={StickyNote}
          closeLabel={editingNote ? 'Close Edit note dialog' : 'Close New note dialog'}
          onClose={closeModal}
        />
        <form onSubmit={submitNote} className="workspace-form-dialog-form">
          <div className="workspace-form-dialog-body">
            <p className="workspace-form-intro">
              Write or paste reference notes, specs, or snippets searchable in every chat in this Space.
            </p>
            <section className="settings-group" aria-labelledby="source-note-heading">
              <h4 id="source-note-heading">Note</h4>
              <div className="settings-rows">
                <div className="workspace-field-row">
                  <label htmlFor="source-note-title" className="workspace-field-label">Title</label>
                  <Input
                    ref={noteTitleRef}
                    id="source-note-title"
                    size="lg"
                    required
                    placeholder="Architecture decisions"
                    value={noteTitle}
                    onChange={(e) => setNoteTitle(e.target.value)}
                  />
                </div>
                <div className="workspace-field-row">
                  <div className="workspace-field-row-header">
                    <label htmlFor="source-note-content" className="workspace-field-label">Markdown content</label>
                    {noteContent.length > 0 && (
                      <span className="font-mono text-caption text-muted">
                        {noteContent.length.toLocaleString()} chars
                      </span>
                    )}
                  </div>
                  <Textarea
                    id="source-note-content"
                    required
                    rows={10}
                    className="min-h-52 resize-y font-mono"
                    placeholder="Write or paste notes, specs, or reference snippets…"
                    value={noteContent}
                    onChange={(e) => setNoteContent(e.target.value)}
                  />
                </div>
              </div>
            </section>
          </div>
          <footer className="workspace-dialog-footer justify-end!">
            <Button type="button" variant="ghost" onClick={closeModal} disabled={isSourceSubmitting}>
              Cancel
            </Button>
            <Button
              type="submit"
              variant="primary"
              disabled={isSourceSubmitting || !noteTitle.trim() || !noteContent.trim()}
            >
              {isSourceSubmitting ? 'Saving…' : editingNote ? 'Save note' : 'Add note'}
            </Button>
          </footer>
        </form>
      </Modal>

      {/* Add GitHub Repo Modal */}
      <Modal
        open={modalMode === 'github'}
        onClose={closeModal}
        ariaLabel="Add GitHub repository"
        className="workspace-form-dialog"
      >
        <DialogHeader
          title="Add GitHub repository"
          icon={Github}
          closeLabel="Close Add GitHub repository dialog"
          onClose={closeModal}
        />
        <form onSubmit={submitGitHub} className="workspace-form-dialog-form">
          <div className="workspace-form-dialog-body">
            <p className="workspace-form-intro">
              Search code and docs on demand. Optionally sync recent issues and pull requests.
            </p>
            <section className="settings-group" aria-labelledby="source-gh-repo-heading">
              <h4 id="source-gh-repo-heading">Repository</h4>
              <div className="settings-rows">
                <SettingsRow
                  title="Source"
                  description={
                    ghTab === 'connected'
                      ? 'Choose a repository from your connected GitHub account.'
                      : 'Connect a public repository by URL or owner/repo.'
                  }
                >
                  <SegmentedControl
                    ariaLabel="GitHub repository source mode"
                    className="workspace-dialog-seg"
                    value={ghTab}
                    onChange={(v) => setGhTab(v === 'public' ? 'public' : 'connected')}
                    options={[
                      { value: 'connected', label: 'Connected GitHub' },
                      { value: 'public', label: 'Public repo URL' },
                    ]}
                  />
                </SettingsRow>
                <div className="workspace-field-row border-t border-line">
                  {ghTab === 'connected' ? (
                    !githubConn ? (
                      <div className="rounded-bench border border-dashed border-line-strong bg-canvas px-4 py-5 text-center">
                        <p className="text-small text-muted">
                          {appConfigured
                            ? 'Connect your GitHub account to browse private and public repositories.'
                            : 'GitHub App OAuth is not configured on this server. Use the Public repo URL tab to connect a public repository.'}
                        </p>
                        {appConfigured ? (
                          <Button
                            type="button"
                            variant="primary"
                            className="mt-3"
                            disabled={startGhConnect.isPending}
                            onClick={handleConnectGitHub}
                          >
                            <Github aria-hidden="true" />
                            {startGhConnect.isPending ? 'Redirecting…' : 'Connect GitHub'}
                          </Button>
                        ) : (
                          <Button
                            type="button"
                            variant="outline"
                            className="mt-3"
                            onClick={() => setGhTab('public')}
                          >
                            Use public repo URL
                          </Button>
                        )}
                      </div>
                    ) : (
                      <div className="space-y-2">
                        <SearchField
                          placeholder="Filter repositories…"
                          value={ghFilter}
                          onChange={(e) => setGhFilter(e.target.value)}
                        />
                        <div className="max-h-44 divide-y divide-line overflow-y-auto rounded-bench border border-line bg-panel">
                          {reposQuery.isLoading ? (
                            <p className="p-3 text-small text-muted">Loading repositories…</p>
                          ) : filteredRepos.length === 0 ? (
                            <p className="p-3 text-small text-muted">No repositories found.</p>
                          ) : (
                            filteredRepos.map((r) => {
                              const active = selectedRepo?.owner === r.owner && selectedRepo?.repo === r.repo;
                              return (
                                <button
                                  key={r.full_name}
                                  type="button"
                                  onClick={() => {
                                    setSelectedRepo(r);
                                    setGhBranch(r.default_branch);
                                  }}
                                  className={cn(
                                    'flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-small transition-colors hover:bg-hover',
                                    active && 'bg-accent-tint font-medium text-accent',
                                  )}
                                >
                                  <span className="flex min-w-0 items-center gap-2">
                                    {active && <Check className="size-3.5 shrink-0" aria-hidden="true" />}
                                    <span className="truncate">{r.full_name}</span>
                                  </span>
                                  <Tag tone={active ? 'strong' : 'default'}>{r.private ? 'Private' : 'Public'}</Tag>
                                </button>
                              );
                            })
                          )}
                        </div>
                      </div>
                    )
                  ) : (
                    <>
                      <label htmlFor="gh-public-url" className="workspace-field-label">
                        Repository URL or owner/repo
                      </label>
                      <Input
                        ref={ghPublicUrlRef}
                        id="gh-public-url"
                        size="lg"
                        required={ghTab === 'public'}
                        placeholder="https://github.com/owner/repo"
                        value={ghPublicUrl}
                        onChange={(e) => setGhPublicUrl(e.target.value)}
                      />
                    </>
                  )}
                </div>
              </div>
            </section>

            {(ghTab === 'public' || selectedRepo) && (
              <section className="settings-group" aria-labelledby="source-gh-scope-heading">
                <h4 id="source-gh-scope-heading">Scope &amp; options</h4>
                <div className="settings-rows">
                  <div className="workspace-field-row">
                    <div className="workspace-field-grid">
                      <div>
                        <label htmlFor="gh-branch" className="workspace-field-label">
                          Branch <span className="workspace-field-optional">(optional)</span>
                        </label>
                        {branchesQuery.data?.branches?.length ? (
                          <Select
                            id="gh-branch"
                            value={ghBranch}
                            onChange={(val) => setGhBranch(String(val))}
                            options={branchesQuery.data.branches.map((b) => ({ value: b.name, label: b.name }))}
                          />
                        ) : (
                          <Input
                            id="gh-branch"
                            placeholder="main"
                            value={ghBranch}
                            onChange={(e) => setGhBranch(e.target.value)}
                          />
                        )}
                      </div>
                      <div>
                        <label htmlFor="gh-prefix" className="workspace-field-label">
                          Subfolder <span className="workspace-field-optional">(optional)</span>
                        </label>
                        <Input
                          id="gh-prefix"
                          placeholder="docs or backend/src"
                          value={ghPathPrefix}
                          onChange={(e) => setGhPathPrefix(e.target.value)}
                        />
                      </div>
                    </div>
                  </div>
                  <div className="divide-y divide-line border-t border-line px-4 py-1">
                    <ToggleSwitch
                      id="gh-include-issues"
                      checked={ghIncludeIssues}
                      onChange={setGhIncludeIssues}
                      label="Index recent Issues"
                      description="Include the 30 most recently updated issues in Space search."
                    />
                    <ToggleSwitch
                      id="gh-include-prs"
                      checked={ghIncludePrs}
                      onChange={setGhIncludePrs}
                      label="Index recent Pull Requests"
                      description="Include the 30 most recently updated pull requests."
                    />
                  </div>
                </div>
              </section>
            )}
          </div>

          <footer className="workspace-dialog-footer justify-end!">
            <Button type="button" variant="ghost" onClick={closeModal} disabled={createSource.isPending}>
              Cancel
            </Button>
            <Button
              type="submit"
              variant="primary"
              disabled={
                createSource.isPending
                || (ghTab === 'connected' ? !selectedRepo : !ghPublicUrl.trim())
              }
            >
              {createSource.isPending ? 'Connecting…' : 'Add repository'}
            </Button>
          </footer>
        </form>
      </Modal>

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
