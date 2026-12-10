import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { ArrowUp, FileText, Paperclip, Square, X } from 'lucide-react';
import { toast } from 'sonner';
import { useChatStore } from '../../store/useChatStore';
import { useUIStore } from '../../store/useUIStore';
import { useAuthStore } from '../../store/useAuthStore';
import { useModels } from '../../hooks/useModels';
import { useActiveSession } from '../../hooks/useActiveSession';
import { useSaveTemporaryChat } from '../../hooks/useSessions';
import { ChatColumn } from '../layout/ChatColumn';
import { Button } from '../ui/Button';
import { IconButton } from '../ui/IconButton';
import { ModelSelector } from './ModelSelector';
import { ContextUsage } from './ContextUsage';
import { useContextUsage } from '../../hooks/useContextUsage';
import { ALL_UPLOAD_ACCEPT, MAX_FILE_BYTES, MAX_UPLOAD_FILES } from '../../lib/constants';
import { formatBytes } from '../../lib/format';
import { cn } from '../../lib/cn';
import { shortcut } from '../../lib/keys';

const GUEST_MAX_BYTES = 3 * 1024 * 1024; // 3 MB for guests
const GUEST_MAX_CHARS = 3000;

const makeAttachmentId = () =>
  typeof crypto !== 'undefined' && crypto.randomUUID
    ? crypto.randomUUID()
    : `att-${Date.now()}-${Math.random().toString(16).slice(2)}`;

// variant: 'docked' sits at the bottom of the chat; 'centered' sits mid-screen (empty temporary chat).
export const ChatComposer = ({
  onSend,
  placeholder,
  isEmpty = false,
  variant = 'docked',
  messages
}) => {
  const navigate = useNavigate();
  const textareaRef = useRef(null);
  const fileInputRef = useRef(null);
  const dragDepthRef = useRef(0);
  const [isDragging, setIsDragging] = useState(false);
  // Once the text wraps past one line, it takes the full width and the tools move
  // to a row below, instead of leaving a dead column above the model and send
  // buttons. It stays stacked until the box is emptied, so it never flickers.
  const [stacked, setStacked] = useState(false);

  const prompt = useChatStore((state) => state.prompt);
  const setPrompt = useChatStore((state) => state.setPrompt);
  const attachments = useChatStore((state) => state.attachments);
  const addAttachments = useChatStore((state) => state.addAttachments);
  const removeAttachment = useChatStore((state) => state.removeAttachment);
  const clearAttachments = useChatStore((state) => state.clearAttachments);
  const isStreaming = useChatStore((state) => state.isStreaming);
  const abortStream = useChatStore((state) => state.abortStream);
  const selectedModelId = useChatStore((state) => state.selectedModel);
  const isTemporaryChat = useChatStore((state) => state.isTemporaryChat);
  const { data: models } = useModels();
  const { sessionId } = useActiveSession();
  const saveTemporaryChat = useSaveTemporaryChat();
  const contextUsage = useContextUsage(messages);

  const activeModel =
    models?.find((m) => m.id === selectedModelId) ||
    models?.find((m) => m.is_default) ||
    models?.[0];
  const supportsVision = activeModel?.supports_vision ?? true;

  const authenticated = useAuthStore(
    (state) => state.status === 'authenticated' && Boolean(state.token)
  );
  const focusRequested = useUIStore((state) => state.composerFocusRequested);
  const consumeComposerFocus = useUIStore((state) => state.consumeComposerFocus);

  const resizeTextarea = () => {
    const textarea = textareaRef.current;
    if (!textarea) return;
    textarea.style.height = 'auto';
    textarea.style.height = `${Math.min(textarea.scrollHeight, 200)}px`;
    // One line is 36px (24px line + 12px padding).
    if (!prompt) setStacked(false);
    else if (textarea.scrollHeight > 44) setStacked(true);
  };

  useLayoutEffect(() => {
    resizeTextarea();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- re-measure when the text or the layout changes
  }, [prompt, stacked]);

  useEffect(() => {
    if (!focusRequested) return undefined;
    const timer = setTimeout(() => {
      const textarea = textareaRef.current;
      if (textarea) {
        textarea.focus();
        const length = textarea.value.length;
        textarea.setSelectionRange(length, length);
      }
      consumeComposerFocus();
    }, 50);
    return () => clearTimeout(timer);
  }, [focusRequested, consumeComposerFocus]);

  const attachFiles = (incoming) => {
    const list = Array.isArray(incoming) ? incoming : incoming ? [incoming] : [];
    const validFiles = list.filter(Boolean);
    if (validFiles.length === 0) return;

    const remainingSlots = MAX_UPLOAD_FILES - attachments.length;
    if (remainingSlots <= 0) {
      toast.error(`You can attach up to ${MAX_UPLOAD_FILES} files per message.`);
      return;
    }

    const toProcess = validFiles.slice(0, remainingSlots);
    if (validFiles.length > remainingSlots) {
      toast.info(`Added the first ${remainingSlots} files. The limit is ${MAX_UPLOAD_FILES}.`);
    }

    const maxBytes = authenticated ? MAX_FILE_BYTES : GUEST_MAX_BYTES;
    const acceptedItems = [];

    for (const file of toProcess) {
      const isImage = file.type.startsWith('image/');
      if (isImage && !supportsVision) {
        toast.error(
          `${activeModel?.name || 'This model'} can't read images. Switch to a model marked Vision.`
        );
        continue;
      }
      if (file.size > maxBytes) {
        if (!authenticated) {
          toast.error(`${file.name} is over the 3 MB guest limit. Sign in to upload up to 10 MB.`, {
            action: {
              label: 'Sign in',
              onClick: () => navigate('/login')
            }
          });
        } else {
          toast.error(`${file.name} is over the 10 MB limit.`);
        }
        continue;
      }
      acceptedItems.push({
        id: makeAttachmentId(),
        file,
        previewUrl: isImage ? URL.createObjectURL(file) : null,
        name: file.name,
        size: file.size,
        isImage
      });
    }

    if (acceptedItems.length > 0) {
      addAttachments(acceptedItems);
    }
  };

  const handleSubmit = (event) => {
    event.preventDefault();
    if (isStreaming) {
      abortStream();
      return;
    }

    const text = prompt.trim();
    if (!text && attachments.length === 0) return;

    const hasImage = attachments.some((att) => att.isImage);
    if (hasImage && !supportsVision) {
      toast.error(
        `${activeModel?.name || 'This model'} can't read images. Remove the image or switch to a model marked Vision.`
      );
      return;
    }

    if (!authenticated && text.length > GUEST_MAX_CHARS) {
      toast.error(
        `Guest messages are limited to ${GUEST_MAX_CHARS.toLocaleString()} characters (this one has ${text.length.toLocaleString()}). Sign in to send longer ones.`,
        {
          action: {
            label: 'Sign in',
            onClick: () => navigate('/login')
          }
        }
      );
      return;
    }

    const defaultPrompt =
      attachments.length > 1
        ? 'Analyze these attached files.'
        : hasImage
          ? 'Describe this image.'
          : 'Analyze this attached document.';

    const accepted = onSend(text || defaultPrompt, attachments);
    if (accepted !== false) {
      setPrompt('');
      clearAttachments();
      requestAnimationFrame(() => {
        resizeTextarea();
        textareaRef.current?.focus();
      });
    }
  };

  const handleKeyDown = (event) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      if (isStreaming) return;
      event.preventDefault();
      handleSubmit(event);
    }
  };

  const canSend = Boolean(prompt.trim() || attachments.length > 0);
  // The empty temporary screen says so in its heading; the marker is for a running chat.
  const showTemporary = authenticated && isTemporaryChat && !isEmpty;
  const showHint = isEmpty && variant === 'docked';

  const saveChat = () => {
    if (!sessionId) return;
    saveTemporaryChat.mutate(sessionId, {
      onSuccess: (result) => {
        // The URL loses ?temporary-chat, so AppShell switches the chat back to normal.
        navigate(`/c/${sessionId}`, { replace: true });
        toast.success(
          result?.memory_jobs > 0
            ? "Chat saved. Aryama will remember what's useful from it."
            : 'Chat saved to your history.'
        );
      },
      onError: (err) => toast.error(err?.message || 'Could not save the chat.')
    });
  };
  const showGuestCount = !authenticated && prompt.length > 2000;

  const handleDragEnter = (event) => {
    event.preventDefault();
    dragDepthRef.current += 1;
    if (event.dataTransfer?.types?.includes('Files')) setIsDragging(true);
  };

  const handleDragOver = (event) => {
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
  };

  const handleDragLeave = (event) => {
    event.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) setIsDragging(false);
  };

  const handleDrop = (event) => {
    event.preventDefault();
    dragDepthRef.current = 0;
    setIsDragging(false);
    attachFiles(Array.from(event.dataTransfer?.files || []));
  };

  return (
    <div className={cn('shrink-0', variant === 'docked' && 'border-t border-line bg-canvas py-3')}>
      <ChatColumn
        as="form"
        onSubmit={handleSubmit}
        onDragEnter={handleDragEnter}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        className={cn(
          'relative border bg-raised transition-colors',
          isDragging
            ? 'border-ink border-dashed bg-hover'
            : 'border-line-strong focus-within:border-accent'
        )}
      >
        {isDragging && (
          <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center bg-canvas/85">
            <p className="font-mono text-caption uppercase tracking-[0.14em] text-ink">
              Drop files to attach
            </p>
          </div>
        )}
        {attachments.length > 0 && (
          <div className="border-b border-line p-2">
            <div className="flex flex-wrap gap-2">
              {attachments.map((att) => (
                <div
                  key={att.id}
                  className="flex max-w-[230px] items-center gap-2 border border-line bg-panel p-1.5 pr-1"
                >
                  {att.isImage && att.previewUrl ? (
                    <img
                      src={att.previewUrl}
                      alt=""
                      className="size-8 shrink-0 border border-line object-cover"
                    />
                  ) : (
                    <div className="flex size-8 shrink-0 items-center justify-center border border-line bg-raised text-muted">
                      <FileText className="size-4" />
                    </div>
                  )}
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-small text-ink" title={att.name}>
                      {att.name}
                    </p>
                    <p className="meta text-caption uppercase tracking-[0.08em] text-note">
                      {formatBytes(att.size)}
                    </p>
                  </div>
                  <IconButton
                    size="sm"
                    label={`Remove ${att.name}`}
                    title="Remove attachment"
                    onClick={() => removeAttachment(att.id)}
                  >
                    <X />
                  </IconButton>
                </div>
              ))}
            </div>
            {attachments.length > 1 && (
              <p className="mt-1.5 font-mono text-caption uppercase tracking-[0.1em] text-note">
                {attachments.length} / {MAX_UPLOAD_FILES} files attached
              </p>
            )}
          </div>
        )}

        <div
          data-stacked={stacked ? 'true' : undefined}
          className={cn(
            'flex flex-wrap items-end gap-x-2 gap-y-1 px-2.5 py-2',
            !stacked && 'sm:flex-nowrap'
          )}
        >
          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept={ALL_UPLOAD_ACCEPT}
            className="hidden"
            onChange={(event) => {
              attachFiles(Array.from(event.target.files || []));
              event.target.value = '';
            }}
          />

          <IconButton
            size="lg"
            label="Attach files"
            title={`Attach up to ${MAX_UPLOAD_FILES} images or documents`}
            onClick={() => fileInputRef.current?.click()}
            disabled={isStreaming}
          >
            <Paperclip />
          </IconButton>

          {/* eslint-disable-next-line no-restricted-syntax -- borderless auto-growing input inside the composer frame */}
          <textarea
            ref={textareaRef}
            rows={1}
            value={prompt}
            onChange={(event) => setPrompt(event.target.value)}
            onKeyDown={handleKeyDown}
            onPaste={(event) => {
              const items = event.clipboardData?.items;
              if (!items) return;
              const pastedFiles = [];
              for (const item of items) {
                if (item.kind === 'file') {
                  const file = item.getAsFile();
                  if (file) pastedFiles.push(file);
                }
              }
              if (pastedFiles.length > 0) {
                event.preventDefault();
                attachFiles(pastedFiles);
              }
            }}
            placeholder={placeholder || 'Ask anything or describe a task…'}
            aria-label="Message"
            className={cn(
              'order-first max-h-[200px] min-h-[36px] w-full resize-none bg-transparent py-1.5 text-body leading-6 text-ink outline-none placeholder:text-note',
              stacked ? 'px-1.5' : 'sm:order-none sm:w-auto sm:flex-1'
            )}
          />

          <div className={cn('ml-auto', !stacked && 'sm:ml-0')}>
            <ModelSelector />
          </div>

          {isStreaming ? (
            // Separate keys keep Send and Stop as different elements, and preventDefault
            // cancels the click's default action: stopping can restore the prompt and
            // re-render this spot as the submit button before the click finishes, which
            // would otherwise submit the form and resend the message.
            <IconButton
              key="stop"
              size="lg"
              variant="primary"
              label="Stop generation"
              onClick={(event) => {
                event.preventDefault();
                abortStream();
              }}
            >
              <Square className="fill-current" />
            </IconButton>
          ) : (
            <IconButton
              key="send"
              type="submit"
              size="lg"
              variant={canSend ? 'primary' : 'outline'}
              label="Send message"
              disabled={!canSend}
            >
              <ArrowUp className="stroke-[2.5]" />
            </IconButton>
          )}
        </div>
      </ChatColumn>

      {(showTemporary || showGuestCount || showHint || contextUsage) && (
        <ChatColumn className="mt-2 flex items-center justify-between gap-3 px-1 font-mono text-caption uppercase tracking-[0.12em] text-note">
          <span className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
            {showTemporary && (
              <span className="flex items-center gap-2 text-accent">
                Temporary chat · not in your history
                {sessionId && (
                  <Button
                    variant="link"
                    size="inline"
                    mono
                    onClick={saveChat}
                    disabled={isStreaming || saveTemporaryChat.isPending}
                  >
                    {saveTemporaryChat.isPending ? 'Saving…' : 'Save chat'}
                  </Button>
                )}
              </span>
            )}
            {showHint && <span>Enter to send · Shift+Enter for a new line</span>}
            {showGuestCount && (
              <span className={prompt.length > GUEST_MAX_CHARS ? 'text-danger' : 'text-muted'}>
                {prompt.length.toLocaleString()} / {GUEST_MAX_CHARS.toLocaleString()} characters
              </span>
            )}
          </span>
          {contextUsage ? (
            <ContextUsage usage={contextUsage} />
          ) : (
            showHint && (
              <span className="hidden shrink-0 sm:inline">{shortcut('mod', '/')} shortcuts</span>
            )
          )}
        </ChatColumn>
      )}
    </div>
  );
};
