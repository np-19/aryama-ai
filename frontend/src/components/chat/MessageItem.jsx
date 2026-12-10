import { useEffect, useState } from 'react';
import { Check, Copy, FileText, Pencil, RotateCw, UserRound, X } from 'lucide-react';
import { toast } from 'sonner';
import { BenchMark } from '../ui/BenchMark';
import { Button } from '../ui/Button';
import { PlainButton } from '../ui/ListRow';
import { Textarea } from '../ui/Field';
import { MessageContent } from './MessageContent';
import { SourcesButton } from './SourcesButton';
import { StepsBlock } from './StepsBlock';
import { ThinkingTrace } from './ThinkingTrace';
import { VersionSwitcher } from './VersionSwitcher';
import { useUIStore } from '../../store/useUIStore';
import { useChatStore } from '../../store/useChatStore';
import { apiRequest, assetUrl } from '../../lib/api';
import { formatBytes, formatTime, formatModelLabel } from '../../lib/format';
import { isUtilityTool, toolRunningText } from '../../lib/constants';
import { cn } from '../../lib/cn';
import { Tag } from '../ui/Tag';

const ActionButton = ({ icon, label, onClick, disabled }) => (
  <Button variant="ghost" size="mini" mono onClick={onClick} disabled={disabled}>
    {icon}
    {label}
  </Button>
);

const STOP_LABELS = {
  stopped: 'Stopped',
  length: 'Cut off at length limit',
  repetition: 'Cut off: repeating'
};

async function getAttachmentSource(path, signal) {
  const response = await apiRequest(path, { signal, rawResponse: true });
  if (response.headers.get('content-type')?.startsWith('application/json')) {
    const { url } = await response.json();
    return { url };
  }
  const url = URL.createObjectURL(await response.blob());
  return { url, release: () => URL.revokeObjectURL(url) };
}

function MessageAttachment({ attachment, onPreview }) {
  const [preview, setPreview] = useState(null);
  const [downloading, setDownloading] = useState(false);
  const { download_path: path, preview_content_type: previewType, previewFile } = attachment;
  const name = attachment.filename || attachment.name || 'Attachment';
  const isImage = attachment.is_image || attachment.isImage;
  const legacyUrl = attachment.url || attachment.previewUrl;

  useEffect(() => {
    if (!isImage) return;
    if (previewFile) {
      const url = URL.createObjectURL(previewFile);
      setPreview({ file: previewFile, url });
      return () => URL.revokeObjectURL(url);
    }
    if (!path || !previewType) return;
    const controller = new AbortController();
    let release;
    getAttachmentSource(path, controller.signal).then((source) => {
      if (controller.signal.aborted) {
        source.release?.();
        return;
      }
      release = source.release;
      setPreview({ path, url: source.url, signed: !source.release });
    }).catch(() => {});
    return () => {
      controller.abort();
      release?.();
    };
  }, [isImage, path, previewFile, previewType]);

  const previewUrl = previewFile
    ? (preview?.file === previewFile ? preview.url : null)
    : (path ? (preview?.path === path ? preview.url : null) : (legacyUrl && assetUrl(legacyUrl)));

  if (isImage && previewUrl) {
    const openPreview = async () => {
      try {
        // A thumbnail can stay on screen longer than its signed URL is valid.
        const url = preview?.signed ? (await getAttachmentSource(path)).url : previewUrl;
        onPreview(url);
      } catch {
        toast.error('Could not open attachment.');
      }
    };
    return (
      <PlainButton
        onClick={openPreview}
        className="flex items-center gap-2 border border-line bg-panel p-1 pr-2 text-left transition-colors hover:border-ink"
        title={`Preview ${name}`}
      >
        <img src={previewUrl} alt="" className="size-8 shrink-0 border border-line object-cover" />
        <span className="max-w-[160px] truncate font-mono text-caption text-ink">{name}</span>
      </PlainButton>
    );
  }

  const download = async () => {
    setDownloading(true);
    try {
      const { url, release } = await getAttachmentSource(path);
      const link = document.createElement('a');
      link.href = url;
      link.download = name;
      link.click();
      if (release) window.setTimeout(release, 1000);
    } catch {
      toast.error('Could not download attachment.');
    } finally {
      setDownloading(false);
    }
  };

  const Chip = path ? PlainButton : 'div';
  return (
    <Chip
      {...(path && { onClick: download, disabled: downloading })}
      className={cn('flex items-center gap-2 border border-line bg-panel px-2.5 py-1.5', path && 'hover:border-ink')}
      title={path ? `Download ${name}` : name}
    >
      <FileText className="size-3.5 shrink-0 text-muted" />
      <span className="max-w-[180px] truncate font-mono text-caption text-ink">{name}</span>
      {attachment.size ? <span className="meta text-caption text-note">{formatBytes(attachment.size)}</span> : null}
    </Chip>
  );
}

export const MessageItem = ({
  message,
  onEditPrompt,
  onRegenerate,
  onShowVersion = null,
  versionsLocked = false,
  showModel = true
}) => {
  const [copied, setCopied] = useState(false);
  const [editing, setEditing] = useState(false);
  const [editDraft, setEditDraft] = useState('');
  const setLightboxUrl = useUIStore((state) => state.setLightboxUrl);
  const showTurnTokens = useUIStore((state) => state.showTurnTokens);
  const openSettings = useUIStore((state) => state.openSettings);
  const activeAttachments = useChatStore((state) => state.activeAttachments);
  const streamingReasoning = useChatStore((state) => state.streamingReasoning);
  const reasoningStartedAt = useChatStore((state) => state.reasoningStartedAt);
  const reasoningEndedAt = useChatStore((state) => state.reasoningEndedAt);
  const isUser = message.role === 'user';
  const isStreaming = Boolean(message.isStreaming);
  const tools = message.tools || [];
  const images = message.images || [];
  const attachments = message.attachments || [];
  const usage = message.usage || null;
  const visibleTools = tools.filter((tool) => !isUtilityTool(tool.name));
  const runningTool = visibleTools.find((tool) => tool.status === 'running');
  const showReasoning = isStreaming && Boolean(streamingReasoning);
  // The thinking trace stands in for the "Generating" line while the model thinks.
  const thinkingNow = showReasoning && !reasoningEndedAt && !runningTool;

  const startEdit = () => {
    setEditDraft(message.content || '');
    setEditing(true);
  };

  const submitEdit = () => {
    const trimmed = editDraft.trim();
    if (!trimmed) return;
    setEditing(false);
    onEditPrompt?.(message.id, trimmed);
  };

  const copyMessage = async () => {
    try {
      await navigator.clipboard.writeText(message.content || '');
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      toast.error('Could not copy message.');
    }
  };

  return (
    <article className="group border-t border-line py-5 first:border-t-0 sm:py-6">
      <header className="mb-3 flex items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2">
          <span
            className={cn(
              'flex size-5 shrink-0 items-center justify-center border',
              isUser
                ? 'border-line-strong bg-raised text-muted'
                : 'border-ink bg-inverse text-inverse-ink'
            )}
          >
            {isUser ? (
              <UserRound className="size-3" />
            ) : (
              <BenchMark className="size-3" />
            )}
          </span>
          <span className="font-mono text-caption font-medium uppercase tracking-[0.14em] text-ink">
            {isUser ? 'You' : 'Aryama'}
          </span>
          {!isUser && message.model && showModel && (
            <>
              <span className="text-caption text-note select-none">|</span>
              <span className="font-mono text-caption tracking-wide text-muted">
                {formatModelLabel(message.model)}
              </span>
            </>
          )}
          {!isUser && !isStreaming && tools.length > 0 && <SourcesButton tools={tools} />}
          {message.createdAt && (
            <span className="flex items-center gap-2 transition-opacity md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100">
              <span className="text-caption text-note select-none">|</span>
              <time dateTime={message.createdAt} className="font-mono text-caption text-note">
                {formatTime(message.createdAt)}
              </time>
            </span>
          )}
          {message.interrupted && (
            <Tag tone="dashed">
              {STOP_LABELS[message.stopReason] || 'Interrupted'}
            </Tag>
          )}
        </div>

        {!isStreaming && !editing && (
          <div className="flex shrink-0 items-center gap-1 opacity-100 transition-opacity md:opacity-0 md:group-focus-within:opacity-100 md:group-hover:opacity-100">
            <ActionButton
              icon={copied ? <Check className="size-3" /> : <Copy className="size-3" />}
              label={copied ? 'Copied' : 'Copy'}
              onClick={copyMessage}
            />
            {isUser && onEditPrompt && (
              <ActionButton icon={<Pencil className="size-3" />} label="Edit" onClick={startEdit} />
            )}
            {!isUser && onRegenerate && (
              <ActionButton
                icon={<RotateCw className="size-3" />}
                label="Regenerate"
                onClick={onRegenerate}
              />
            )}
          </div>
        )}
      </header>

      {isUser ? (
        <div className="border border-line bg-raised px-4 py-3 text-body leading-7 text-ink">
          {attachments.length > 0 && (
            <div className="mb-2.5 flex flex-wrap gap-2">
              {attachments.map((attachment, idx) => (
                <MessageAttachment
                  key={attachment.id || `${attachment.filename || attachment.name}-${idx}`}
                  attachment={attachment}
                  onPreview={setLightboxUrl}
                />
              ))}
            </div>
          )}

          {editing ? (
            <div className="space-y-2.5">
              <Textarea
                rows={3}
                autoFocus
                aria-label="Edit message"
                value={editDraft}
                onChange={(e) => setEditDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    e.preventDefault();
                    setEditing(false);
                  } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey || !e.shiftKey)) {
                    e.preventDefault();
                    submitEdit();
                  }
                }}
                className="resize-y p-2.5 text-body leading-6"
              />
              <div className="flex items-center justify-between gap-2">
                <span className="meta text-caption text-note">
                  {onShowVersion
                    ? 'The current version and its replies are kept'
                    : 'Editing replaces turns after this message'}
                </span>
                <div className="flex items-center gap-1.5">
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    onClick={() => setEditing(false)}
                  >
                    <X className="size-3" />
                    Cancel
                  </Button>
                  <Button
                    type="button"
                    size="xs"
                    variant="primary"
                    onClick={submitEdit}
                    disabled={!editDraft.trim()}
                  >
                    <Check className="size-3" />
                    Save and send
                  </Button>
                </div>
              </div>
            </div>
          ) : (
            <p className="whitespace-pre-wrap">{message.content}</p>
          )}
        </div>
      ) : (
        <div className="min-w-0">
          {showReasoning && (
            <ThinkingTrace
              text={streamingReasoning}
              startedAt={reasoningStartedAt}
              endedAt={reasoningEndedAt}
            />
          )}

          {tools.length > 0 && <StepsBlock tools={tools} isStreaming={isStreaming} />}

          {images.length > 0 && (
            // Shown at their own size (up to the column) next to each other,
            // not letterboxed in a fixed 16:10 box.
            <div className="my-4 flex flex-wrap items-start gap-3">
              {images.map((image, index) => {
                const url = assetUrl(image);
                return (
                  <img
                    key={`${url}-${index}`}
                    src={url}
                    alt={`Generated image ${index + 1}`}
                    loading="lazy"
                    onClick={() => setLightboxUrl(url)}
                    className="block h-auto max-h-[28rem] w-auto max-w-full cursor-zoom-in border border-line bg-raised"
                  />
                );
              })}
            </div>
          )}

          {message.content ? (
            <>
              <MessageContent
                content={message.content}
                tools={tools}
                shownImages={images}
                isStreaming={isStreaming}
                showCaret={isStreaming}
              />
            </>
          ) : thinkingNow ? null : isStreaming ? (
            <div className="flex items-center gap-2 py-1 font-mono text-caption uppercase tracking-[0.12em] text-muted">
              <span className="size-1.5 animate-pulse bg-ink" />
              {runningTool
                ? toolRunningText(runningTool.name)
                : activeAttachments.length > 0
                  ? `Reading ${activeAttachments.length} ${activeAttachments.length === 1 ? 'file' : 'files'}`
                  : 'Generating'}
            </div>
          ) : (
            <p className="font-mono text-caption uppercase tracking-[0.1em] text-note">
              No content
            </p>
          )}

          {showTurnTokens && usage && !isStreaming && (
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-line pt-2 font-mono text-caption text-muted">
              <span title="Input and output tokens summed across all model calls for this reply">
                Turn total {usage.estimated ? '~' : ''}{usage.totalTokens.toLocaleString()} tokens
                {' · '}{usage.inputTokens.toLocaleString()} in · {usage.outputTokens.toLocaleString()} out
                {usage.llmCalls > 1 ? ' · ' + usage.llmCalls + ' model calls' : ''}
              </span>
              {usage.contextTokens > 0 && (
                <Button
                  variant="ghost"
                  size="mini"
                  mono
                  onClick={() => openSettings('usage')}
                  title="Context used by the last model call. Open usage settings."
                  className="-mr-1.5"
                >
                  Context {(usage.contextEstimated ?? usage.estimated) ? '~' : ''}
                  {usage.contextTokens.toLocaleString()}
                </Button>
              )}
            </div>
          )}
        </div>
      )}

      {onShowVersion && !editing && (
        <VersionSwitcher message={message} onShow={onShowVersion} disabled={versionsLocked} />
      )}
    </article>
  );
};
