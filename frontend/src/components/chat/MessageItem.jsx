import { useState } from 'react';
import { Check, Copy, FileText, Pencil, RotateCw, UserRound, X } from 'lucide-react';
import { toast } from 'sonner';
import { BenchMark } from '../ui/BenchMark';
import { Button } from '../ui/Button';
import { PlainButton } from '../ui/ListRow';
import { Textarea } from '../ui/Field';
import { MessageContent } from '../../render/MessageContent';
import { StepsBlock } from '../../render/blocks/StepsBlock';
import { ThinkingTrace } from './ThinkingTrace';
import { useUIStore } from '../../store/useUIStore';
import { useChatStore } from '../../store/useChatStore';
import { assetUrl } from '../../lib/api';
import { formatBytes, formatTime, formatModelLabel, formatTokens } from '../../lib/format';
import { isUtilityTool, toolRunningText } from '../../lib/constants';
import { cn } from '../../lib/cn';
import { Tag } from '../ui/Tag';

const ActionButton = ({ icon, label, onClick, disabled }) => (
  <Button variant="ghost" size="mini" mono onClick={onClick} disabled={disabled}>
    {icon}
    {label}
  </Button>
);

const REPLY_LABEL = { choices: 'Choice', form: 'Form' };

const STOP_LABELS = {
  stopped: 'Stopped',
  length: 'Cut off at length limit',
  repetition: 'Cut off: repeating'
};

export const MessageItem = ({
  message,
  onEditPrompt,
  onRegenerate,
  blockReplies = null,
  blockMode = 'locked',
  onBlockReply = null,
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
  // A user turn that answers a choices/form block renders compactly in mono.
  const replyLabel = isUser && message.replyTo ? REPLY_LABEL[message.replyTo.kind] || 'Reply' : null;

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
          {replyLabel && (
            <>
              <span className="text-caption text-note select-none">|</span>
              <span
                data-testid="reply-label"
                className="font-mono text-caption uppercase tracking-[0.14em] text-muted"
              >
                {replyLabel}
              </span>
            </>
          )}
          {!isUser && message.model && showModel && (
            <>
              <span className="text-caption text-note select-none">|</span>
              <span className="font-mono text-caption tracking-wide text-muted">
                {formatModelLabel(message.model)}
              </span>
            </>
          )}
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
            {isUser ? (
              onEditPrompt && (
                <ActionButton
                  icon={<Pencil className="size-3" />}
                  label="Edit"
                  onClick={startEdit}
                />
              )
            ) : (
              <>
                <ActionButton
                  icon={
                    copied ? (
                      <Check className="size-3" />
                    ) : (
                      <Copy className="size-3" />
                    )
                  }
                  label={copied ? 'Copied' : 'Copy'}
                  onClick={copyMessage}
                />
                {onRegenerate && (
                  <ActionButton
                    icon={<RotateCw className="size-3" />}
                    label="Regenerate"
                    onClick={onRegenerate}
                  />
                )}
              </>
            )}
          </div>
        )}
      </header>

      {isUser ? (
        <div
          className={cn(
            'border border-line bg-raised text-ink',
            replyLabel && !editing
              ? 'px-3 py-2 font-mono text-small leading-6'
              : 'px-4 py-3 text-body leading-7'
          )}
        >
          {attachments.length > 0 && (
            <div className="mb-2.5 flex flex-wrap gap-2">
              {attachments.map((att, idx) => {
                const isImg = Boolean(att.is_image || att.isImage);
                const rawUrl = att.url || att.previewUrl;
                const resolvedUrl = rawUrl ? assetUrl(rawUrl) : null;
                const name = att.filename || att.name || 'Attachment';
                if (isImg && resolvedUrl) {
                  return (
                    <PlainButton
                      key={`${name}-${idx}`}
                      onClick={() => setLightboxUrl(resolvedUrl)}
                      className="group/att flex items-center gap-2 border border-line bg-panel p-1 pr-2 text-left transition-colors hover:border-ink"
                      title={`Preview ${name}`}
                    >
                      <img
                        src={resolvedUrl}
                        alt={name}
                        className="size-8 shrink-0 border border-line object-cover"
                      />
                      <span className="max-w-[160px] truncate font-mono text-caption text-ink">
                        {name}
                      </span>
                    </PlainButton>
                  );
                }
                return (
                  <div
                    key={`${name}-${idx}`}
                    className="flex items-center gap-2 border border-line bg-panel px-2.5 py-1.5"
                    title={name}
                  >
                    <FileText className="size-3.5 shrink-0 text-muted" />
                    <span className="max-w-[180px] truncate font-mono text-caption text-ink">
                      {name}
                    </span>
                    {att.size ? (
                      <span className="meta text-caption text-note">
                        {formatBytes(att.size)}
                      </span>
                    ) : null}
                  </div>
                );
              })}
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
                  Editing replaces turns after this message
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
            <div className="my-3 space-y-3">
              {images.map((image, index) => {
                const url = assetUrl(image);
                return (
                  <figure
                    key={`${url}-${index}`}
                    className="aspect-[4/3] overflow-hidden border border-line bg-raised"
                  >
                    <img
                      src={url}
                      alt="Generated artifact"
                      loading="lazy"
                      onClick={() => setLightboxUrl(url)}
                      className="h-full w-full cursor-zoom-in object-contain"
                    />
                    <figcaption className="flex items-center justify-between border-t border-line px-2.5 py-1.5">
                      <span className="font-mono text-caption uppercase tracking-[0.12em] text-note">
                        Artifact {String(index + 1).padStart(2, '0')} / Image
                      </span>
                      <Button
                        variant="ghost"
                        size="mini"
                        mono
                        onClick={() => setLightboxUrl(url)}
                        className="-mr-1.5"
                      >
                        Open
                      </Button>
                    </figcaption>
                  </figure>
                );
              })}
            </div>
          )}

          {message.content ? (
            <>
              <MessageContent
                content={message.content}
                tools={tools}
                isStreaming={isStreaming}
                messageId={isStreaming ? null : message.id}
                blockReplies={blockReplies}
                blockMode={blockMode}
                onBlockReply={onBlockReply}
              />
              {isStreaming && <span className="stream-caret" aria-hidden="true" />}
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
              <span>
                {usage.estimated ? '~' : ''}
                {usage.inputTokens.toLocaleString()} in · {usage.estimated ? '~' : ''}
                {usage.outputTokens.toLocaleString()} out · {usage.estimated ? '~' : ''}
                {formatTokens(usage.totalTokens)} tok
                {usage.estimated ? ' (est.)' : ''}
              </span>
              <Button
                variant="ghost"
                size="mini"
                mono
                onClick={() => openSettings('usage')}
                title="Open Usage settings"
                className="-mr-1.5"
              >
                Ctx {usage.estimated ? '~' : ''}
                {formatTokens(usage.contextTokens)}
              </Button>
            </div>
          )}
        </div>
      )}
    </article>
  );
};
