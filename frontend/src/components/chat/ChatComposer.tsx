import {
  useCallback,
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
import { ArrowUp, Check, CircleStop, Paperclip, Timer } from 'lucide-react';
import { toast } from 'sonner';
import { useChatStore } from '../../store/useChatStore';
import { useUIStore } from '../../store/useUIStore';
import { useAuthStore } from '../../store/useAuthStore';
import { useComposerModel } from '../../hooks/useComposerModel';
import { useFloatingDismiss } from '../../hooks/useFloating';
import { ChatColumn } from '../layout/ChatColumn';
import { Button } from '../ui/Button';
import { PlainButton } from '../ui/ListRow';
import { Textarea } from '../ui/Field';
import { ComposerAttachmentList } from './ComposerAttachmentList';
import { ComposerAttachMenu } from './ComposerAttachMenu';
import { ModelSelector } from './ModelSelector';
import { ALL_UPLOAD_ACCEPT, chatInputLimitError, MAX_CHAT_FILE_BYTES, MAX_CHAT_IMAGE_BYTES, MAX_UPLOAD_FILES } from '../../lib/constants';
import { compressChatImage } from '../../lib/imageCompression';
import { cn } from '../../lib/cn';
import { shortcut } from '../../lib/keys';
import type { UserFileItem } from '../../types/api';

const GUEST_MAX_CHARS = 3000;

export interface ComposerAttachment {
  id: string;
  file?: File;
  existingFileId?: string;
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
  columnWide = false,
  columnClassName
}: ChatComposerProps) => {
  const navigate = useNavigate();
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const attachBtnRef = useRef<HTMLButtonElement>(null);
  const attachMenuRef = useRef<HTMLDivElement>(null);
  const dragDepthRef = useRef(0);
  const [temporaryMemory, setTemporaryMemory] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [attachMenuOpen, setAttachMenuOpen] = useState(false);
  const [filePickerOpen, setFilePickerOpen] = useState(false);
  const closeAttachMenu = useCallback(() => setAttachMenuOpen(false), []);
  useFloatingDismiss([attachBtnRef, attachMenuRef], attachMenuOpen, closeAttachMenu);

  const prompt = useChatStore((state) => state.prompt);
  const setPrompt = useChatStore((state) => state.setPrompt);
  const attachments = useChatStore((state) => state.attachments) as ComposerAttachment[];
  const addAttachments = useChatStore((state) => state.addAttachments);
  const removeAttachment = useChatStore((state) => state.removeAttachment);
  const clearAttachments = useChatStore((state) => state.clearAttachments);
  const isStreaming = useChatStore((state) => state.isStreaming);
  const abortStream = useChatStore((state) => state.abortStream);
  const { activeModel } = useComposerModel(spaceId, spaceModelId);

  const supportsVision = activeModel?.supports_vision ?? true;

  const authenticated = useAuthStore(
    (state) => state.status === 'authenticated' && Boolean(state.token)
  );
  const focusRequested = useUIStore((state) => state.composerFocusRequested);
  const consumeComposerFocus = useUIStore((state) => state.consumeComposerFocus);

  useEffect(() => {
    if (!authenticated && attachments.length > 0) {
      clearAttachments();
    }
  }, [authenticated, attachments.length, clearAttachments]);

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

  const promptSignInForUploads = () => {
    toast.error('Sign in to attach files or images.', {
      action: {
        label: 'Sign in',
        onClick: () => navigate('/login')
      }
    });
  };

  const attachFiles = async (incoming: File | File[] | null | undefined) => {
    const list = Array.isArray(incoming) ? incoming : incoming ? [incoming] : [];
    const validFiles = list.filter(Boolean);
    if (validFiles.length === 0) return;

    if (!authenticated) {
      promptSignInForUploads();
      return;
    }

    const remainingSlots = MAX_UPLOAD_FILES - attachments.length;
    if (remainingSlots <= 0) {
      toast.error(`You can attach up to ${MAX_UPLOAD_FILES} files per message.`);
      return;
    }

    const toProcess = validFiles.slice(0, remainingSlots);
    if (validFiles.length > remainingSlots) {
      toast.info(`Added the first ${remainingSlots} files. The limit is ${MAX_UPLOAD_FILES}.`);
    }

    const acceptedItems: ComposerAttachment[] = [];

    for (const rawFile of toProcess) {
      const isImage = rawFile.type.startsWith('image/');
      if (isImage && !supportsVision) {
        toast.error(
          `${activeModel?.name || 'This model'} can't read images. Switch to a model marked Vision.`
        );
        continue;
      }
      const file = isImage ? await compressChatImage(rawFile) : rawFile;
      const limit = isImage ? MAX_CHAT_IMAGE_BYTES : MAX_CHAT_FILE_BYTES;
      const limitLabel = isImage ? '20 MB' : '50 MB';
      if (file.size > limit) {
        toast.error(`${file.name} is over the ${limitLabel} limit.`);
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

  const attachExistingFiles = (chosen: UserFileItem[]) => {
    const remainingSlots = MAX_UPLOAD_FILES - attachments.length;
    if (remainingSlots <= 0) {
      toast.error(`You can attach up to ${MAX_UPLOAD_FILES} files per message.`);
      return;
    }
    const items: ComposerAttachment[] = [];
    for (const file of chosen.slice(0, remainingSlots)) {
      if (attachments.some((att) => att.existingFileId === file.id)) continue;
      items.push({
        id: makeAttachmentId(),
        existingFileId: file.id,
        previewUrl: null,
        name: file.filename,
        size: file.size_bytes,
        isImage: file.is_image,
      });
    }
    if (items.length > 0) addAttachments(items);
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
    const limitError = chatInputLimitError(text, attachments, authenticated);
    if (limitError) {
      toast.error(limitError);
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

  const canSend = Boolean(prompt.trim() || (authenticated && attachments.length > 0));
  const showHint = isEmpty && variant === 'docked';
  const showGuestCount = !authenticated && prompt.length > 2000;
  const centered = variant === 'centered';

  const handleDragEnter = (event: DragEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!authenticated) return;
    dragDepthRef.current += 1;
    if (event.dataTransfer?.types?.includes('Files')) setIsDragging(true);
  };

  const handleDragOver = (event: DragEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = authenticated ? 'copy' : 'none';
  };

  const handleDragLeave = (event: DragEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!authenticated) return;
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) setIsDragging(false);
  };

  const handleDrop = (event: DragEvent<HTMLFormElement>) => {
    event.preventDefault();
    dragDepthRef.current = 0;
    setIsDragging(false);
    const files = Array.from(event.dataTransfer?.files || []);
    if (files.length === 0) return;
    if (!authenticated) {
      promptSignInForUploads();
      return;
    }
    void attachFiles(files);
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
      if (!authenticated) {
        promptSignInForUploads();
        return;
      }
      void attachFiles(pastedFiles);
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
          centered && 'composer-form--draft',
          isDragging && 'composer-dragging',
          columnClassName
        )}
      >
        {authenticated && isDragging && (
          <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center rounded-surface bg-canvas/90">
            <p className="text-small font-semibold text-ink">
              Drop files to attach
            </p>
          </div>
        )}

        {authenticated && <ComposerAttachmentList attachments={attachments} onRemove={removeAttachment} />}
          {authenticated && (
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept={ALL_UPLOAD_ACCEPT}
              className="hidden"
              onChange={(event) => {
                void attachFiles(Array.from(event.target.files || []));
                event.target.value = '';
              }}
            />
          )}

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

        <div className="composer-row">
          <Button
            ref={attachBtnRef}
            variant="quiet"
            size="sm"
            aria-label="Attach files"
            aria-haspopup={authenticated ? 'menu' : undefined}
            aria-expanded={authenticated ? attachMenuOpen : undefined}
            aria-disabled={!authenticated || undefined}
            title={authenticated
              ? `Attach up to ${MAX_UPLOAD_FILES} files and 64 MiB total (20 MiB per image, 50 MiB per document)`
              : 'Sign in to attach files or images'}
            onClick={() => (authenticated ? setAttachMenuOpen((open) => !open) : promptSignInForUploads())}
            disabled={isStreaming}
            className={cn('composer-attach', !authenticated && 'opacity-50')}
          >
            <Paperclip aria-hidden="true" />
            <span className="composer-control-label">Attach</span>
          </Button>

          <div className="composer-send-group">
            <ModelSelector spaceId={spaceId} spaceModelId={spaceModelId} />
            {isStreaming ? (
              // Separate keys keep Send and Stop distinct so stopping mid-click never submits.
              <Button
                key="stop"
                size="sm"
                variant="outline"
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
                variant="primary"
                className="composer-submit study-action"
                aria-label="Send message"
                disabled={!canSend}
              >
                <ArrowUp aria-hidden="true" />
                <span className="composer-control-label">Send</span>
              </Button>
            )}
          </div>
        </div>
      </ChatColumn>

      {authenticated && variant === 'centered' && (
        <ChatColumn className={cn('composer-draft-settings', columnClassName)}>
          <PlainButton
            type="button"
            className="composer-temporary"
            aria-pressed={temporaryMemory}
            title="Hidden from history. Memory stays off. Expires after 24 hours."
            onClick={() => setTemporaryMemory((value) => !value)}
          >
            <Timer aria-hidden="true" />
            <span>Temporary chat</span>
            <span className="composer-temporary-mark" aria-hidden="true">
              {temporaryMemory && <Check />}
            </span>
          </PlainButton>
          {temporaryMemory && (
            <p className="composer-temporary-note">Hidden from history. Memory stays off. Expires after 24 hours.</p>
          )}
        </ChatColumn>
      )}
      {(showGuestCount || showHint) && (
        <ChatColumn
          wide={columnWide}
          className={cn(
            'mt-1.5 flex items-center justify-between gap-3 px-1 text-caption text-note',
            !showGuestCount && 'hidden sm:flex',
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
          {showHint && (
            <span className="hidden shrink-0 sm:inline">{shortcut('mod', '/')} shortcuts</span>
          )}
        </ChatColumn>
      )}
      {authenticated && (
        <ComposerAttachMenu
          open={attachMenuOpen}
          anchorRef={attachBtnRef}
          panelRef={attachMenuRef}
          isStreaming={isStreaming}
          attachmentCount={attachments.length}
          fileInputRef={fileInputRef}
          filePickerOpen={filePickerOpen}
          supportsVision={supportsVision}
          onCloseMenu={() => setAttachMenuOpen(false)}
          onOpenFilePicker={() => setFilePickerOpen(true)}
          onCloseFilePicker={() => setFilePickerOpen(false)}
          onSelectExistingFiles={attachExistingFiles}
        />
      )}
    </div>
  );
};
