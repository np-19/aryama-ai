import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
  type FormEvent,
  type KeyboardEvent,
  type SyntheticEvent
} from 'react';
import { useNavigate } from 'react-router';
import { CircleStop, FileText, Paperclip, Send, X } from 'lucide-react';
import { toast } from 'sonner';
import { useChatStore } from '../../store/useChatStore';
import { useUIStore } from '../../store/useUIStore';
import { useAuthStore } from '../../store/useAuthStore';
import { useComposerModel } from '../../hooks/useComposerModel';
import { ChatColumn } from '../layout/ChatColumn';
import { Button } from '../ui/Button';
import { Textarea } from '../ui/Field';
import { IconButton } from '../ui/IconButton';
import { ModelSelector } from './ModelSelector';
import { ContextUsage } from './ContextUsage';
import { useContextUsage } from '../../hooks/useContextUsage';
import { ALL_UPLOAD_ACCEPT, MAX_FILE_BYTES, MAX_UPLOAD_FILES } from '../../lib/constants';
import { formatBytes } from '../../lib/format';
import { cn } from '../../lib/cn';
import { shortcut } from '../../lib/keys';
import type { ChatMessageItem } from './MessageItem';

const GUEST_MAX_BYTES = 3 * 1024 * 1024; // 3 MB for guests
const GUEST_MAX_CHARS = 3000;

export interface ComposerAttachment {
  id: string;
  file: File;
  previewUrl: string | null;
  name: string;
  size: number;
  isImage: boolean;
  [key: string]: unknown;
}

export interface SendOptions {
  temporaryMemory?: boolean;
}

export interface ChatComposerProps {
  onSend: (
    text: string,
    attachments?: ComposerAttachment[],
    options?: SendOptions
  ) => boolean | void;
  spaceId?: string | null;
  spaceModelId?: string | null;
  placeholder?: string;
  isEmpty?: boolean;
  variant?: 'docked' | 'centered';
  messages?: ChatMessageItem[];
  columnWide?: boolean;
  columnClassName?: string;
}

const makeAttachmentId = (): string =>
  typeof crypto !== 'undefined' && crypto.randomUUID
    ? crypto.randomUUID()
    : `att-${Date.now()}-${Math.random().toString(16).slice(2)}`;

// variant: 'docked' anchors at the bottom of a view; 'centered' sits inline on empty/start pages.
export const ChatComposer = ({
  onSend,
  spaceId,
  spaceModelId,
  placeholder,
  isEmpty = false,
  variant = 'docked',
  messages,
  columnWide = false,
  columnClassName
}: ChatComposerProps) => {
  const navigate = useNavigate();
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const dragDepthRef = useRef(0);
  const [temporaryMemory, setTemporaryMemory] = useState(false);
  const [isDragging, setIsDragging] = useState(false);

  const prompt = useChatStore((state) => state.prompt);
  const setPrompt = useChatStore((state) => state.setPrompt);
  const attachments = useChatStore((state) => state.attachments) as ComposerAttachment[];
  const addAttachments = useChatStore((state) => state.addAttachments);
  const removeAttachment = useChatStore((state) => state.removeAttachment);
  const clearAttachments = useChatStore((state) => state.clearAttachments);
  const isStreaming = useChatStore((state) => state.isStreaming);
  const abortStream = useChatStore((state) => state.abortStream);
  const { activeModel } = useComposerModel(spaceId, spaceModelId);
  const contextUsage = useContextUsage(messages, activeModel);

  const supportsVision = activeModel?.supports_vision ?? true;

  const authenticated = useAuthStore(
    (state) => state.status === 'authenticated' && Boolean(state.token)
  );
  const focusRequested = useUIStore((state) => state.composerFocusRequested);
  const consumeComposerFocus = useUIStore((state) => state.consumeComposerFocus);

  useLayoutEffect(() => {
    const textarea = textareaRef.current;
    if (!textarea) return;
    textarea.style.height = 'auto';
    textarea.style.height = `${Math.min(textarea.scrollHeight, 200)}px`;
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

  const attachFiles = (incoming: File | File[] | null | undefined) => {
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
    const acceptedItems: ComposerAttachment[] = [];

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

  const handleSubmit = (event: SyntheticEvent) => {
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

    const accepted = onSend(text || defaultPrompt, attachments, { temporaryMemory });
    if (accepted !== false) {
      setPrompt('');
      clearAttachments();
      requestAnimationFrame(() => {
        const textarea = textareaRef.current;
        if (textarea) {
          textarea.style.height = 'auto';
          textarea.focus();
        }
      });
    }
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      if (isStreaming) return;
      event.preventDefault();
      handleSubmit(event);
    }
  };

  const canSend = Boolean(prompt.trim() || attachments.length > 0);
  const showHint = isEmpty && variant === 'docked';
  const showGuestCount = !authenticated && prompt.length > 2000;
  const centered = variant === 'centered';

  const handleDragEnter = (event: DragEvent<HTMLFormElement>) => {
    event.preventDefault();
    dragDepthRef.current += 1;
    if (event.dataTransfer?.types?.includes('Files')) setIsDragging(true);
  };

  const handleDragOver = (event: DragEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
  };

  const handleDragLeave = (event: DragEvent<HTMLFormElement>) => {
    event.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) setIsDragging(false);
  };

  const handleDrop = (event: DragEvent<HTMLFormElement>) => {
    event.preventDefault();
    dragDepthRef.current = 0;
    setIsDragging(false);
    attachFiles(Array.from(event.dataTransfer?.files || []));
  };

  const handlePaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const items = event.clipboardData?.items;
    if (!items) return;
    const pastedFiles: File[] = [];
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
  };

  return (
    <div
      className={cn(
        'shrink-0',
        !centered && 'composer-dock'
      )}
    >
      <ChatColumn
        as="form"
        aria-label="Message composer"
        wide={columnWide}
        onSubmit={handleSubmit as (event: FormEvent<HTMLElement>) => void}
        onDragEnter={handleDragEnter as (event: DragEvent<HTMLElement>) => void}
        onDragOver={handleDragOver as (event: DragEvent<HTMLElement>) => void}
        onDragLeave={handleDragLeave as (event: DragEvent<HTMLElement>) => void}
        onDrop={handleDrop as (event: DragEvent<HTMLElement>) => void}
        className={cn(
          'composer-form',
          isDragging && 'composer-dragging',
          columnClassName
        )}
      >
        {isDragging && (
          <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center rounded-surface bg-canvas/90">
            <p className="text-small font-semibold text-ink">
              Drop files to attach
            </p>
          </div>
        )}

        {attachments.length > 0 && (
          <div className="composer-attachments">
            <ul aria-label="Attached files" className="composer-file-list">
              {attachments.map((att) => (
                <li key={att.id} className="composer-file">
                  {att.isImage && att.previewUrl ? (
                    <img
                      src={att.previewUrl}
                      alt=""
                      className="size-8 shrink-0 rounded-sm object-cover"
                    />
                  ) : (
                    <FileText aria-hidden="true" className="size-4 shrink-0 text-muted" />
                  )}
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-small text-ink" title={att.name}>
                      {att.name}
                    </p>
                    <p className="text-caption tabular-nums text-note">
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
                </li>
              ))}
            </ul>
            {attachments.length > 1 && (
              <p className="px-3 pb-1 text-caption tabular-nums text-note">
                {attachments.length} / {MAX_UPLOAD_FILES} files attached
              </p>
            )}
          </div>
        )}

        <div className="composer-row">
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

          <Textarea
            variant="bare"
            ref={textareaRef}
            rows={1}
            value={prompt}
            onChange={(event) => setPrompt(event.target.value)}
            onKeyDown={handleKeyDown}
            onPaste={handlePaste}
            placeholder={placeholder || 'Ask anything…'}
            aria-label="Message"
            className="composer-input"
          />

          <Button
            variant="ghost"
            size="sm"
            aria-label="Attach files"
            title={`Attach up to ${MAX_UPLOAD_FILES} images or documents`}
            onClick={() => fileInputRef.current?.click()}
            disabled={isStreaming}
            className="composer-attach"
          >
            <Paperclip aria-hidden="true" />
          </Button>

          <ModelSelector spaceId={spaceId} spaceModelId={spaceModelId} />

          <div className="shrink-0">
            {isStreaming ? (
              // Separate keys keep Send and Stop distinct so stopping mid-click never submits.
              <Button
                key="stop"
                size="sm"
                variant="quiet"
                className="composer-submit"
                aria-label="Stop generation"
                onClick={(event) => {
                  event.preventDefault();
                  abortStream();
                }}
              >
                <CircleStop aria-hidden="true" />
                <span className="composer-control-label">Stop</span>
              </Button>
            ) : (
              <Button
                key="send"
                type="submit"
                size="sm"
                variant={canSend ? 'primary' : 'ghost'}
                className="composer-submit"
                aria-label="Send message"
                disabled={!canSend}
              >
                <Send aria-hidden="true" />
                <span className="composer-control-label">Send</span>
              </Button>
            )}
          </div>
        </div>
      </ChatColumn>

      {authenticated && variant === 'centered' && (
        <ChatColumn className={cn('mt-2 px-1 text-small text-muted', columnClassName)}>
          <label className="inline-flex cursor-pointer items-center gap-2">
            <input
              type="checkbox"
              checked={temporaryMemory}
              onChange={(e) => setTemporaryMemory(e.target.checked)}
            />
            Temporary chat
          </label>
          {temporaryMemory && <p>Hidden from history. Memory stays off. Expires after 24 hours.</p>}
        </ChatColumn>
      )}
      {(showGuestCount || showHint || contextUsage) && (
        <ChatColumn
          wide={columnWide}
          className={cn(
            'mt-1.5 flex items-center justify-between gap-3 px-1 text-caption text-note',
            !showGuestCount && !contextUsage && 'hidden sm:flex',
            columnClassName
          )}
        >
          <span className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
            {showHint && <span className="hidden sm:inline">Enter to send · Shift+Enter for a new line</span>}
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
