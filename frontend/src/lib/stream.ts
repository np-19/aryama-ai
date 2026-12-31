import type { ChatSseEvent } from '../types/api';
import {
  ApiError,
  apiUrl,
  clearToken,
  getToken,
  setGuestSessionId,
  refreshAccessToken
} from './api';
import { isAbortError } from './errors';

interface ErrorPayload {
  detail?: string | Array<{ msg?: string; message?: string }>;
  error?: string;
  message?: string;
}

const messageFromText = (text: string, fallback: string): string => {
  if (!text) return fallback;
  try {
    const payload = JSON.parse(text) as ErrorPayload;
    if (Array.isArray(payload.detail)) {
      return payload.detail.map((entry) => entry?.msg || entry?.message).join('; ');
    }
    return payload.detail || payload.error || payload.message || fallback;
  } catch {
    return text;
  }
};

export type StreamAttachmentInput = File | { file?: File; existingFileId?: string; isImage?: boolean };

export interface StreamChatResponseOptions {
  prompt: string;
  sessionId?: string | null;
  spaceId?: string | null;
  temporaryMemory?: boolean;
  model?: string | null;
  thinking?: string | null;
  attachments?: StreamAttachmentInput[];
  truncateFromMessageId?: string | null;
  skipSaveUserMessage?: boolean;
  isRetry?: boolean;
  signal?: AbortSignal;
  onEvent: (event: ChatSseEvent) => void;
  _isRetry?: boolean;
}

export interface StreamChatResult {
  completed: boolean;
  error: string | null;
}

export const streamChatResponse = async ({
  prompt,
  sessionId,
  spaceId,
  temporaryMemory,
  model,
  thinking = null,
  attachments = [],
  truncateFromMessageId = null,
  skipSaveUserMessage = false,
  isRetry = false,
  signal,
  onEvent,
  _isRetry = false
}: StreamChatResponseOptions): Promise<StreamChatResult> => {
  const token = getToken();
  const userTimezone =
    typeof Intl !== 'undefined' && Intl.DateTimeFormat
      ? Intl.DateTimeFormat().resolvedOptions().timeZone
      : 'Asia/Kolkata';

  const form = new FormData();
  form.append('prompt', prompt);
  if (sessionId) form.append('session_id', sessionId);
  if (temporaryMemory && !sessionId) form.append('temporary_memory', 'true');
  if (spaceId) form.append('space_id', spaceId);
  if (model) form.append('model', model);
  if (thinking) form.append('thinking', thinking);
  if (truncateFromMessageId) form.append('truncate_from_message_id', truncateFromMessageId);
  if (skipSaveUserMessage) form.append('skip_save_user_message', 'true');
  if (isRetry) form.append('is_retry', 'true');
  if (Array.isArray(attachments) && attachments.length > 0) {
    attachments.forEach((item) => {
      if (!(item instanceof File) && item?.existingFileId) {
        form.append('existing_file_ids', item.existingFileId);
        return;
      }
      const fileObj = item instanceof File ? item : item?.file;
      if (!fileObj) return;
      const isImg =
        !(item instanceof File) && item?.isImage !== undefined
          ? item.isImage
          : fileObj.type?.startsWith('image/');
      form.append(isImg ? 'images' : 'files', fileObj);
    });
  }
  if (userTimezone) form.append('timezone', userTimezone);

  const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};
  if (userTimezone) headers['X-Timezone'] = userTimezone;

  let response: Response;
  try {
    response = await fetch(apiUrl('/api/chat/stream'), {
      method: 'POST',
      headers,
      body: form,
      credentials: 'include',
      signal
    });
  } catch (error) {
    if (isAbortError(error)) throw error;
    const netError = new ApiError(
      'Unable to reach the server. Check your connection and try again.',
      0,
      null,
      { code: 'network_error', retryable: true }
    );
    console.error('[chat-stream] network error:', { sessionId, model, error });
    throw netError;
  }

  const headerRequestId = response.headers.get('X-Request-ID');

  // Capture session ID from response header for guest sessions
  const responseSessionId = response.headers.get('X-Session-ID');
  if (responseSessionId && !token) {
    setGuestSessionId(responseSessionId);
  }

  if (response.status === 401 && token) {
    if (!_isRetry) {
      try {
        const refreshedToken = await refreshAccessToken();
        if (refreshedToken) {
          return await streamChatResponse({
            prompt,
            sessionId,
            spaceId,
            temporaryMemory,
            model,
            thinking,
            attachments,
            truncateFromMessageId,
            skipSaveUserMessage,
            isRetry,
            signal,
            onEvent,
            _isRetry: true
          });
        }
      } catch {
        /* Refresh failed, proceed to unauthorized */
      }
    }
    clearToken();
    window.dispatchEvent(new CustomEvent('bench:unauthorized'));
  }

  if (!response.ok) {
    const text = await response.text().catch(() => '');
    const apiError = new ApiError(
      messageFromText(text, `Chat request failed (${response.status})`),
      response.status,
      text,
      { requestId: headerRequestId }
    );
    if (response.status >= 500 || response.status === 429) {
      console.error('[chat-stream] http error:', { sessionId, model, status: response.status, requestId: headerRequestId, message: apiError.message });
    }
    throw apiError;
  }

  if (!response.body) {
    throw new Error('Streaming is not supported by this browser.');
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let completed = false;
  let streamError: string | null = null;

  const dispatchBlock = (block: string): void => {
    const dataLines = block
      .split(/\r?\n/)
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trimStart());

    if (dataLines.length === 0) return;

    let event: ChatSseEvent;
    try {
      event = JSON.parse(dataLines.join('\n')) as ChatSseEvent;
    } catch {
      console.warn('[chat-stream] malformed SSE frame ignored');
      return;
    }

    if (event.type === 'error') {
      const msg =
        (typeof event.message === 'string' && event.message) ||
        'The agent encountered an error.';
      streamError = msg;
      console.error('[chat-stream] model error:', {
        sessionId: responseSessionId ?? sessionId,
        model,
        message: msg,
        code: typeof event.code === 'string' && event.code ? event.code : undefined,
        retryable: typeof event.retryable === 'boolean' ? event.retryable : true,
        requestId:
          (typeof event.request_id === 'string' && event.request_id
            ? event.request_id
            : headerRequestId) ?? undefined
      });
    }
    if (event.type === 'done') completed = true;
    onEvent(event);
  };

  try {
    while (!completed) {
      const { value, done } = await reader.read();
      if (done) {
        buffer += decoder.decode();
        break;
      }

      buffer += decoder.decode(value, { stream: true });
      const blocks = buffer.split(/\r?\n\r?\n/);
      buffer = blocks.pop() || '';

      for (const block of blocks) {
        dispatchBlock(block);
        if (completed) break;
      }
    }

    if (!completed && buffer.trim()) dispatchBlock(buffer);
  } finally {
    reader.releaseLock();
  }

  return { completed, error: streamError };
};
