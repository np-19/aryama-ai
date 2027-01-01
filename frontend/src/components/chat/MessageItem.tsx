import { memo, useState, type ReactNode } from 'react';
import { Check, Copy, Pencil, RotateCw } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '../ui/Button';
import { PlainButton } from '../ui/ListRow';
import { Textarea } from '../ui/Field';
import { MessageContent } from './MessageContent';
import { MessageAttachment, type MessageAttachmentItem } from './MessageAttachment';
import { GenUIRenderer, type GenUIToolCall } from '../genui/GenUIRenderer';
import { SourcesButton } from './SourcesButton';
import { StepsBlock } from './StepsBlock';
import { ThinkingTrace } from './ThinkingTrace';
import { VersionSwitcher } from './VersionSwitcher';
import { useUIStore } from '../../store/useUIStore';
import { useChatStore } from '../../store/useChatStore';
import { assetUrl } from '../../lib/api';
import { formatTime, formatModelLabel } from '../../lib/format';
import { isUtilityTool, toolRunningText } from '../../lib/constants';
import { cn } from '../../lib/cn';
import { Tag } from '../ui/Tag';
import type { NormalizedTool } from '../../lib/inspector';
import type { NormalizedHistoryMessage } from '../../lib/messages';

export type { MessageAttachmentItem };

export interface ChatMessageItem extends Omit<NormalizedHistoryMessage, 'tools' | 'images' | 'createdAt' | 'attachments'> {
  attachments?: MessageAttachmentItem[];
  tools?: NormalizedTool[];
  images?: string[];
  createdAt?: string | null;
  isStreaming?: boolean;
}

interface ActionButtonProps {
  icon: ReactNode;
  label: string;
  onClick: () => void;
  disabled?: boolean;
}

const ActionButton = ({ icon, label, onClick, disabled }: ActionButtonProps) => (
  <Button
    variant="ghost"
    size="mini"
    aria-label={label}
    title={label}
    className="message-action rounded-lg text-muted hover:text-ink"
    onClick={onClick}
    disabled={disabled}
  >
    {icon}
    <span className="message-action-label">{label}</span>
  </Button>
);

const STOP_LABELS: Record<string, string> = {
  stopped: 'Stopped',
  length: 'Cut off at length limit',
  repetition: 'Cut off: repeating'
};
const EMPTY_ITEMS: never[] = [];

export interface MessageItemProps {
  message: ChatMessageItem;
  onEditPrompt?: (messageId: string, content: string) => void;
  onRegenerate?: () => void;
  onShowVersion?: ((messageId: string) => void) | null;
  versionsLocked?: boolean;
  showModel?: boolean;
}

export const MessageItem = memo(({
  message,
  onEditPrompt,
  onRegenerate,
  onShowVersion = null,
  versionsLocked = false,
  showModel = true
}: MessageItemProps) => {
  const [copied, setCopied] = useState(false);
  const [editing, setEditing] = useState(false);
  const [editDraft, setEditDraft] = useState('');
  const setLightboxUrl = useUIStore((state) => state.setLightboxUrl);
  const showTurnTokens = useUIStore((state) => state.showTurnTokens);
  const openSettings = useUIStore((state) => state.openSettings);
  const isUser = message.role === 'user';
  const isStreaming = Boolean(message.isStreaming);
  const activeAttachments = useChatStore((state) => (isStreaming ? state.activeAttachments : EMPTY_ITEMS));
  const streamingReasoning = useChatStore((state) => (isStreaming ? state.streamingReasoning : ''));
  const reasoningStartedAt = useChatStore((state) => (isStreaming ? state.reasoningStartedAt : null));
  const reasoningEndedAt = useChatStore((state) => (isStreaming ? state.reasoningEndedAt : null));
  const tools = message.tools || EMPTY_ITEMS;
  const images = message.images || EMPTY_ITEMS;
  const attachments = (message.attachments || []).filter(file => !file.generated);
  const exports = tools.flatMap(tool => {
    if (tool.name !== 'execute_python_code') return [];
    const result = tool.result as { outputs?: MessageAttachmentItem[] } | null;
    return Array.isArray(result?.outputs) ? result.outputs.filter(file =>
      file?.generated && /^\/api\/chat\/sessions\/[a-f0-9-]+\/messages\/[a-f0-9-]+\/attachments\/[a-f0-9-]+$/i.test(file.download_path || '')
    ) : [];
  });
  const usage = message.usage || null;
  const visibleTools = tools.filter((tool) => !isUtilityTool(tool.name));
  const runningTool = visibleTools.find((tool) => tool.status === 'running');
  const reasoningText = isStreaming ? streamingReasoning : message.reasoning || '';
  const showReasoning = Boolean(reasoningText);
  // The thinking trace stands in for the "Generating" line while the model thinks.
  const thinkingNow = isStreaming && showReasoning && !reasoningEndedAt && !runningTool;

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

  if (isUser) {
    return (
      <article className="group chat-air-message chat-air-message--user flex flex-col items-end">
        {attachments.length > 0 && (
          <div className="mb-2 flex max-w-[min(84%,56ch)] flex-wrap justify-end gap-1.5">
            {attachments.map((attachment, idx) => (
              <MessageAttachment
                key={attachment.id || `${attachment.filename || attachment.name}-${idx}`}
                attachment={attachment}
                onPreview={setLightboxUrl}
              />
            ))}
          </div>
        )}

        <div
          className={cn(
            'chat-air-user-bubble text-body leading-7 [overflow-wrap:anywhere]',
            editing && 'chat-air-user-bubble--editing'
          )}
        >
          {editing ? (
            <div className="space-y-3">
              <Textarea
                variant="bare"
                rows={1}
                autoFocus
                aria-label="Edit message"
                value={editDraft}
                ref={(el) => {
                  if (!el) return;
                  el.style.height = 'auto';
                  el.style.height = `${Math.min(el.scrollHeight, 240)}px`;
                }}
                onChange={(e) => {
                  setEditDraft(e.target.value);
                  e.target.style.height = 'auto';
                  e.target.style.height = `${Math.min(e.target.scrollHeight, 240)}px`;
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    e.preventDefault();
                    setEditing(false);
                  } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey || !e.shiftKey)) {
                    e.preventDefault();
                    submitEdit();
                  }
                }}
                className="w-full max-h-60 resize-none overflow-y-auto border-0 bg-transparent px-0.5 py-0.5 text-body leading-7 focus:outline-none focus-visible:outline-none"
              />
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="meta text-caption text-note">
                  {onShowVersion
                    ? 'The current version and its replies are kept'
                    : 'Editing replaces turns after this message'}
                </span>
                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="rounded-full bg-surface-tertiary/70 px-3.5 hover:bg-surface-tertiary"
                    onClick={() => setEditing(false)}
                  >
                    Cancel
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="primary"
                    className="rounded-full px-4"
                    onClick={submitEdit}
                    disabled={!editDraft.trim()}
                  >
                    Save and send
                  </Button>
                </div>
              </div>
            </div>
          ) : (
            <p className="whitespace-pre-wrap">{message.content}</p>
          )}
        </div>

        {!editing && (
          <div className="mt-1.5 flex flex-wrap items-center justify-end gap-1.5 opacity-100 transition-opacity md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100">
            {onShowVersion && (
              <VersionSwitcher message={message} onShow={onShowVersion} disabled={versionsLocked} compact />
            )}
            {message.createdAt && (
              <time dateTime={message.createdAt} className="px-1 font-mono text-caption tabular-nums text-faint">
                {formatTime(message.createdAt)}
              </time>
            )}
            {!isStreaming && (
              <>
                <ActionButton
                  icon={copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
                  label={copied ? 'Copied' : 'Copy'}
                  onClick={copyMessage}
                />
                {onEditPrompt && (
                  <ActionButton icon={<Pencil className="size-3.5" />} label="Edit" onClick={startEdit} />
                )}
              </>
            )}
          </div>
        )}
      </article>
    );
  }

  return (
    <article className="group chat-air-message chat-air-message--model">
      <div className="mx-auto w-full min-w-0">
        {showReasoning && (
          <ThinkingTrace
            text={reasoningText}
            startedAt={isStreaming ? reasoningStartedAt : null}
            endedAt={isStreaming ? reasoningEndedAt : null}
            durationMs={isStreaming ? null : message.reasoningDurationMs ?? null}
            isStreaming={isStreaming}
          />
        )}

        {tools.length > 0 && <StepsBlock tools={tools} isStreaming={isStreaming} />}

        {exports.length > 0 && (
          <div className="my-2 flex flex-wrap gap-2" aria-label="Generated files">
            {exports.map(file => <MessageAttachment key={file.id} attachment={file} onPreview={setLightboxUrl} />)}
          </div>
        )}

        {images.length > 0 && (
          // Shown at their own size (up to the column) next to each other,
          // not letterboxed in a fixed 16:10 box.
          <div className="my-4 flex flex-wrap items-start gap-3">
            {images.map((image, index) => {
              const url = assetUrl(image);
              const description = `Generated image ${index + 1}`;
              return (
                <PlainButton
                  key={`${url}-${index}`}
                  aria-label={`Preview ${description.toLowerCase()}`}
                  onClick={() => setLightboxUrl(url)}
                  className="max-w-full cursor-zoom-in rounded-2xl"
                >
                  <img
                    src={url}
                    alt={description}
                    loading="lazy"
                    className="block h-auto max-h-[28rem] w-auto max-w-full rounded-2xl bg-surface-secondary"
                  />
                </PlainButton>
              );
            })}
          </div>
        )}

        {tools.length > 0 && <GenUIRenderer tools={tools as GenUIToolCall[]} isStreaming={isStreaming} />}

        {message.content ? (
          <MessageContent
            content={message.content}
            tools={tools}
            shownImages={images}
            isStreaming={isStreaming}
            showCaret={isStreaming}
          />
        ) : thinkingNow ? null : isStreaming ? (
          <div className="flex items-center gap-2 py-1 text-small text-muted">
            <span
              className={cn(
                'animate-pulse rounded-full bg-accent',
                runningTool || activeAttachments.length > 0 ? 'size-1.5' : 'size-2'
              )}
              aria-hidden="true"
            />
            {runningTool ? (
              <span>{toolRunningText(runningTool.name)}</span>
            ) : activeAttachments.length > 0 ? (
              <span>
                {`Reading ${activeAttachments.length} ${activeAttachments.length === 1 ? 'file' : 'files'}`}
              </span>
            ) : (
              <span className="sr-only">Generating response</span>
            )}
          </div>
        ) : (
          <p className="font-mono text-caption text-note">
            No content
          </p>
        )}

        {!isStreaming && (
          <footer className="chat-air-footer">
            <div className="flex flex-wrap items-center gap-1">
              <ActionButton
                icon={copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
                label={copied ? 'Copied' : 'Copy'}
                onClick={copyMessage}
              />
              {onRegenerate && (
                <ActionButton
                  icon={<RotateCw className="size-3.5" />}
                  label="Regenerate"
                  onClick={onRegenerate}
                />
              )}
              {tools.length > 0 && <SourcesButton tools={tools} />}
              {onShowVersion && (
                <VersionSwitcher message={message} onShow={onShowVersion} disabled={versionsLocked} compact />
              )}
              {message.interrupted && (
                <Tag tone="strong" className="min-w-0 max-w-full [overflow-wrap:anywhere]">
                  {(message.stopReason && STOP_LABELS[message.stopReason]) || 'Interrupted'}
                </Tag>
              )}
            </div>

            {(message.createdAt || (message.model && showModel)) && (
              <div className="flex items-center gap-2 font-mono text-caption tabular-nums text-faint">
                {message.model && showModel && (
                  <span className="min-w-0 [overflow-wrap:anywhere]">
                    {formatModelLabel(message.model)}
                  </span>
                )}
                {message.model && showModel && message.createdAt && (
                  <span aria-hidden="true" className="select-none">·</span>
                )}
                {message.createdAt && (
                  <time dateTime={message.createdAt}>
                    {formatTime(message.createdAt)}
                  </time>
                )}
              </div>
            )}
          </footer>
        )}

        {showTurnTokens && usage && !isStreaming && (
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-line/60 pt-2 font-mono text-caption text-muted">
            <span title="Input and output tokens summed across all model calls for this reply">
              Turn total {usage.estimated ? '~' : ''}{usage.totalTokens.toLocaleString()} tokens
              {' · '}{usage.inputTokens.toLocaleString()} in · {usage.outputTokens.toLocaleString()} out
              {usage.llmCalls > 1 ? ' · ' + usage.llmCalls + ' model calls' : ''}
            </span>
            {usage.contextTokens !== null && usage.contextTokens > 0 && (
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
    </article>
  );
});
