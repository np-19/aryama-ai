import {
  ApiError,
  apiUrl,
  clearToken,
  getToken,
  getGuestSessionId,
  setGuestSessionId,
  clearGuestSessionId,
  refreshAccessToken
} from './api';

export { getGuestSessionId, clearGuestSessionId, setGuestSessionId };

const messageFromText = (text, fallback) => {
  if (!text) return fallback;
  try {
    const payload = JSON.parse(text);
    if (Array.isArray(payload.detail)) {
      return payload.detail.map((entry) => entry?.msg || entry?.message).join('; ');
    }
    return payload.detail || payload.error || payload.message || fallback;
  } catch {
    return text;
  }
};

export const streamChatResponse = async ({
  prompt,
  sessionId,
  spaceId,
  model,
  thinking = null,
  attachments = [],
  imageFile,
  documentFile,
  isTemporary = false,
  temporaryPersonalized = false,
  truncateFromMessageId = null,
  skipSaveUserMessage = false,
  replyTo = null,
  signal,
  onEvent,
  _isRetry = false
}) => {
  const token = getToken();
  const userTimezone =
    typeof Intl !== 'undefined' && Intl.DateTimeFormat
      ? Intl.DateTimeFormat().resolvedOptions().timeZone
      : 'Asia/Kolkata';

  const form = new FormData();
  form.append('prompt', prompt);
  if (sessionId) form.append('session_id', sessionId);
  if (spaceId) form.append('space_id', spaceId);
  if (model) form.append('model', model);
  if (thinking) form.append('thinking', thinking);
  if (isTemporary) form.append('is_temporary', 'true');
  if (isTemporary && temporaryPersonalized) form.append('temp_personalized', 'true');
  if (truncateFromMessageId) form.append('truncate_from_message_id', truncateFromMessageId);
  if (skipSaveUserMessage) form.append('skip_save_user_message', 'true');
  // Marks this turn as the answer to a choices/form block: {message_id, block_index, kind}.
  if (replyTo) form.append('reply_to', JSON.stringify(replyTo));
  if (Array.isArray(attachments) && attachments.length > 0) {
    attachments.forEach((item) => {
      const fileObj = item?.file || item;
      if (!fileObj) return;
      const isImg = item?.isImage ?? fileObj.type?.startsWith('image/');
      form.append(isImg ? 'images' : 'files', fileObj);
    });
  } else {
    if (imageFile) form.append('image', imageFile);
    if (documentFile) form.append('file', documentFile);
  }
  if (userTimezone) form.append('timezone', userTimezone);

  const headers = token ? { Authorization: `Bearer ${token}` } : {};
  if (userTimezone) headers['X-Timezone'] = userTimezone;

  const response = await fetch(apiUrl('/api/chat/stream'), {
    method: 'POST',
    headers,
    body: form,
    credentials: 'include',
    signal
  });

  // Capture session ID from response header for guest sessions
  const responseSessionId = response.headers.get('X-Session-ID');
  if (responseSessionId && !token) {
    setGuestSessionId(responseSessionId);
  }

  if (response.status === 401) {
    if (!_isRetry) {
      try {
        const refreshedToken = await refreshAccessToken();
        if (refreshedToken) {
          return await streamChatResponse({
            prompt,
            sessionId,
            spaceId,
            model,
            thinking,
            attachments,
            imageFile,
            documentFile,
            isTemporary,
            temporaryPersonalized,
            truncateFromMessageId,
            skipSaveUserMessage,
            replyTo,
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
    throw new ApiError(
      messageFromText(text, `Chat request failed (${response.status})`),
      response.status
    );
  }

  if (!response.body) {
    throw new Error('Streaming is not supported by this browser.');
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let completed = false;
  let streamError = null;

  const dispatchBlock = (block) => {
    const dataLines = block
      .split('\n')
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trimStart());

    if (dataLines.length === 0) return;

    let event;
    try {
      event = JSON.parse(dataLines.join('\n'));
    } catch {
      return;
    }

    if (event.type === 'error') streamError = event.message || 'The agent encountered an error.';
    if (event.type === 'done') completed = true;
    onEvent(event);
  };

  try {
    while (!completed) {
      const { value, done } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const blocks = buffer.split('\n\n');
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
