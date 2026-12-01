import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { ArrowUp, FileText, Paperclip, Square, X } from 'lucide-react';
import { toast } from 'sonner';
import { useChatStore } from '../../store/useChatStore';
import { useUIStore } from '../../store/useUIStore';
import { useAuthStore } from '../../store/useAuthStore';
import { useModels } from '../../hooks/useModels';
import { ChatColumn } from '../layout/ChatColumn';
import { ALL_UPLOAD_ACCEPT, MAX_FILE_BYTES, MAX_UPLOAD_FILES } from '../../lib/constants';
import { formatBytes } from '../../lib/format';
import { cn } from '../../lib/cn';

const GUEST_MAX_BYTES = 3 * 1024 * 1024; // 3 MB for guests
const GUEST_MAX_CHARS = 3000;

const makeAttachmentId = () =>
  typeof crypto !== 'undefined' && crypto.randomUUID
    ? crypto.randomUUID()
    : `att-${Date.now()}-${Math.random().toString(16).slice(2)}`;

export const ChatComposer = ({ onSend, placeholder }) => {
  const navigate = useNavigate();
  const textareaRef = useRef(null);
  const fileInputRef = useRef(null);
  const dragDepthRef = useRef(0);
  const [isDragging, setIsDragging] = useState(false);

  const prompt = useChatStore((state) => state.prompt);
  const setPrompt = useChatStore((state) => state.setPrompt);
  const attachments = useChatStore((state) => state.attachments);
  const addAttachments = useChatStore((state) => state.addAttachments);
  const removeAttachment = useChatStore((state) => state.removeAttachment);
  const clearAttachments = useChatStore((state) => state.clearAttachments);
  const isStreaming = useChatStore((state) => state.isStreaming);
  const abortStream = useChatStore((state) => state.abortStream);
  const selectedModelId = useChatStore((state) => state.selectedModel);
  const { data: models } = useModels();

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
  };

  useEffect(() => {
    resizeTextarea();
  }, [prompt]);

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
      toast.error(`Maximum ${MAX_UPLOAD_FILES} files can be attached per message.`);
      return;
    }

    const toProcess = validFiles.slice(0, remainingSlots);
    if (validFiles.length > remainingSlots) {
      toast.info(`Only the first ${remainingSlots} file(s) were added (max ${MAX_UPLOAD_FILES}).`);
    }

    const maxBytes = authenticated ? MAX_FILE_BYTES : GUEST_MAX_BYTES;
    const acceptedItems = [];

    for (const file of toProcess) {
      const isImage = file.type.startsWith('image/');
      if (isImage && !supportsVision) {
        toast.error(
          `The active model (${activeModel?.name || 'Selected model'}) does not support image attachments. Please switch to a vision model.`
        );
        continue;
      }
      if (file.size > maxBytes) {
        if (!authenticated) {
          toast.error(`"${file.name}" exceeds the 3MB guest limit. Sign in for 10MB uploads.`, {
            action: {
              label: 'Sign in',
              onClick: () => navigate('/login')
            }
          });
        } else {
          toast.error(`"${file.name}" must be 10 MB or smaller.`);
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
        `The active model (${activeModel?.name || 'Selected model'}) does not support image attachments. Please remove the image or select a vision model.`
      );
      return;
    }

    if (!authenticated && text.length > GUEST_MAX_CHARS) {
      toast.error(
        `Guest prompts are limited to ${GUEST_MAX_CHARS.toLocaleString()} characters (currently ${text.length.toLocaleString()}). Sign in to send larger prompts.`,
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
    <div className="shrink-0 border-t border-line bg-canvas py-3">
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
            : 'border-line-strong focus-within:border-ink'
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
                  <button
                    type="button"
                    onClick={() => removeAttachment(att.id)}
                    className="flex size-6 shrink-0 items-center justify-center text-muted hover:bg-hover hover:text-ink"
                    aria-label={`Remove ${att.name}`}
                    title="Remove attachment"
                  >
                    <X className="size-3" />
                  </button>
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

        <div className="flex items-end gap-2 px-2.5 py-2">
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

          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            disabled={isStreaming}
            className="flex size-8 shrink-0 items-center justify-center text-muted transition-colors hover:bg-hover hover:text-ink disabled:opacity-40"
            title={`Attach up to ${MAX_UPLOAD_FILES} images or documents`}
            aria-label="Attach files"
          >
            <Paperclip className="size-4" />
          </button>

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
            placeholder={placeholder || "Describe a task, ask a question, attach up to 10 files, or paste…"}
            aria-label="Message"
            className="max-h-[200px] min-h-[36px] w-full resize-none bg-transparent py-1.5 text-body leading-6 text-ink outline-none placeholder:text-note"
          />

          {isStreaming ? (
            <button
              type="button"
              onClick={abortStream}
              className="flex size-8 shrink-0 items-center justify-center border border-ink bg-inverse text-inverse-ink transition-opacity hover:opacity-90"
              aria-label="Stop generation"
              title="Stop generation"
            >
              <Square className="size-3 fill-current" />
            </button>
          ) : (
            <button
              type="submit"
              disabled={!canSend}
              className={cn(
                'flex size-8 shrink-0 items-center justify-center border transition-colors',
                canSend
                  ? 'border-accent bg-accent text-accent-ink hover:opacity-90'
                  : 'border-line bg-transparent text-note'
              )}
              aria-label="Send message"
              title="Send message"
            >
              <ArrowUp className="size-4 stroke-[2.5]" />
            </button>
          )}
        </div>
      </ChatColumn>

      <ChatColumn className="mt-2 flex items-center justify-between px-1 font-mono text-caption uppercase tracking-[0.12em] text-note">
        <span className="flex items-center gap-2">
          <span>{authenticated ? 'Enter send / Shift+Enter newline' : 'Guest session'}</span>
          {!authenticated && prompt.length > 2000 && (
            <span
              className={cn(
                'rounded-bench px-1 py-0.5 font-mono text-caption font-semibold',
                prompt.length > GUEST_MAX_CHARS ? 'bg-danger/20 text-danger' : 'text-muted'
              )}
            >
              {prompt.length.toLocaleString()} / {GUEST_MAX_CHARS.toLocaleString()}
            </span>
          )}
        </span>
        <span className="hidden sm:inline">
          {authenticated ? '⌘/ shortcuts' : 'Sign in to save chats'}
        </span>
      </ChatColumn>
    </div>
  );
};
