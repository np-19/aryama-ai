import { useStoppedReply } from './useStoppedReply';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation } from 'react-router';
import { useChatStore } from '../store/useChatStore';
import {
  createId,
  normalizeHistory,
  type NormalizedHistoryMessage,
  type RawHistoryMessage
} from '../lib/messages';
import { useShowVersion } from './useSessions';
import { normalizeAttachments, attachmentMetadata } from './turnRequest';
import type { TurnRequest } from './chatTurnTypes';
import { useStreamTurn } from './useStreamTurn';
import {
  type TurnErrorDetails,
  type FailedTurnState,
  type UseChatTurnParams,
  type UseChatTurnResult
} from './chatTurnTypes';

export {
  type TurnErrorDetails,
  type TurnAttachmentInput,
  type ChatTurnOptions,
  type ChatTurnAttachment,
  type FailedTurnState,
  type UseChatTurnParams,
  type UseChatTurnResult
} from './chatTurnTypes';

/**
 * Owns the streaming turn lifecycle for a chat view: optimistic messages,
 * SSE handling, abort, edit/regenerate/retry, and query-cache synchronization.
 */
export const useChatTurn = ({
  sessionId,
  activeSpaceId,
  authenticated,
  history
}: UseChatTurnParams): UseChatTurnResult => {
  const location = useLocation();
  const setPrompt = useChatStore((state) => state.setPrompt);

  const [messages, setMessages] = useState<NormalizedHistoryMessage[]>([]);
  const [turnError, setTurnErrorState] = useState<string | null>(null);
  const [turnErrorDetails, setTurnErrorDetails] = useState<TurnErrorDetails | null>(null);

  const setTurnError: React.Dispatch<React.SetStateAction<string | null>> = useCallback((value) => {
    setTurnErrorState((prev) => {
      const next = typeof value === 'function' ? value(prev) : value;
      if (next === null) setTurnErrorDetails(null);
      return next;
    });
  }, []);

  const previousPath = useRef(location.pathname);
  const activeTurnRef = useRef<string | null>(null);
  const failedTurnRef = useRef<FailedTurnState | null>(null);
  const acknowledgedPath = useRef<string | null>(null);
  const { cancel: cancelRecovery, reconcile, accepts } = useStoppedReply();
  const { mutate: showVersion, isPending: switchingVersion } = useShowVersion();

  const handleShowVersion = useCallback(
    (messageId: string) => {
      if (useChatStore.getState().isStreaming || !sessionId) return;
      cancelRecovery();
      showVersion({ sessionId, messageId });
    },
    [sessionId, showVersion, cancelRecovery]
  );

  useEffect(() => {
    if (previousPath.current === location.pathname) return;
    previousPath.current = location.pathname;

    const openingSavedChat = acknowledgedPath.current === location.pathname;
    acknowledgedPath.current = null;
    if (openingSavedChat) return;

    activeTurnRef.current = null;
    failedTurnRef.current = null;
    cancelRecovery();
    const store = useChatStore.getState();
    if (store.isStreaming) {
      store.abortStream();
      store.resetTurn();
    }
    setMessages([]);
    setTurnError(null);
  }, [location.pathname, cancelRecovery]);

  useEffect(
    () => () => {
      activeTurnRef.current = null;
      const store = useChatStore.getState();
      if (store.isStreaming) {
        store.abortStream();
        store.resetTurn();
      }
    },
    []
  );

  useEffect(() => {
    if (!history || useChatStore.getState().isStreaming) return;
    const normalized = normalizeHistory(history as RawHistoryMessage[]);
    if (!accepts(normalized)) return;
    if (normalized.length > 0) {
      setMessages(normalized);
      setTurnError(null);
    }
  }, [history, location.pathname, accepts]);

  const runTurn = useStreamTurn({
    sessionId, activeSpaceId, authenticated, setMessages, setTurnError, setTurnErrorDetails,
    activeTurnRef, failedTurnRef, acknowledgedPath, cancelRecovery, reconcile
  });

  const sendRequest = useCallback(
    (request: TurnRequest, truncateFromMessageId: string | null = null): boolean => {
      const { text, attachments } = request;
      if (useChatStore.getState().isStreaming) return false;

      // The last turn got no answer: its message is still in the thread and its text is
      // back in the composer. Sending again replaces that unanswered message instead of
      // stacking a copy under it. The backend may already have saved it, so truncate
      // from it there too (a client-only id matches nothing and is ignored).
      const failedTurn = failedTurnRef.current;
      failedTurnRef.current = null;
      let isRetry = false;
      if (failedTurn?.kind === 'send' && failedTurn.userMsgId) {
        const failedId = failedTurn.userMsgId;
        setMessages((previous) => {
          const idx = previous.findIndex((m) => m.id === failedId);
          return idx < 0 ? previous : previous.slice(0, idx);
        });
        truncateFromMessageId = truncateFromMessageId || failedId;
        isRetry = true;
      }

      setTurnError(null);
      const userMsgId = createId();
      setMessages((previous) => [
        ...previous,
        {
          id: userMsgId,
          role: 'user',
          content: text,
          attachments: attachments.map((a) => ({
            ...attachmentMetadata(a), url: a.url, previewFile: a.file ?? null,
            uploading: Boolean(a.file && !a.existingFileId)
          })),
          tools: [],
          images: [],
          createdAt: new Date().toISOString()
        }
      ]);

      const turnId = createId();
      void runTurn(request, turnId, userMsgId, {
        truncateFromMessageId,
        isRetry
      });
      return true;
    },
    [runTurn]
  );

  const handleSend = useCallback<UseChatTurnResult['handleSend']>(
    (text, attachments = [], options = {}) => sendRequest({
      text,
      attachments: normalizeAttachments(attachments),
      temporaryMemory: options.temporaryMemory ?? false
    }, options.truncateFromMessageId),
    [sendRequest]
  );

  const handleEditPrompt = useCallback(
    (messageId: string, nextContent: string) => {
      if (useChatStore.getState().isStreaming) return;
      const trimmed = (nextContent || '').trim();
      if (!trimmed) return;

      const targetIdx = messages.findIndex((m) => m.id === messageId);
      if (targetIdx < 0) return;

      const originalMsg = messages[targetIdx];
      const newUserMsgId = createId();
      setTurnError(null);
      setMessages((previous) => [
        ...previous.slice(0, targetIdx),
        {
          id: newUserMsgId,
          role: 'user',
          content: trimmed,
          attachments: originalMsg.attachments || [],
          tools: [],
          images: [],
          createdAt: new Date().toISOString()
        }
      ]);

      const turnId = createId();
      void runTurn({ text: trimmed, attachments: [], temporaryMemory: false }, turnId, newUserMsgId, {
        truncateFromMessageId: messageId,
        skipSaveUserMessage: false,
        earlier: authenticated && messages[targetIdx + 1] ? messages : null
      });
    },
    [authenticated, messages, runTurn]
  );

  const lastUserMessage = useMemo(
    () => [...messages].reverse().find((message) => message.role === 'user'),
    [messages]
  );

  const handleRegenerate = useCallback(() => {
    if (useChatStore.getState().isStreaming || !lastUserMessage) return;
    const lastIdx = messages.length - 1;
    const lastMsg = messages[lastIdx];
    const isLastModel = lastMsg && lastMsg.role === 'model';

    setTurnError(null);
    if (isLastModel) {
      setMessages((previous) => previous.slice(0, lastIdx));
    }

    const turnId = createId();
    void runTurn(
      { text: lastUserMessage.rawContent || lastUserMessage.content, attachments: [], temporaryMemory: false },
      turnId,
      lastUserMessage.id,
      {
        truncateFromMessageId: isLastModel ? lastMsg.id : null,
        skipSaveUserMessage: true,
        earlier: isLastModel ? messages : null
      }
    );
  }, [lastUserMessage, messages, runTurn]);

  const handleRetry = useCallback(() => {
    if (useChatStore.getState().isStreaming) return;
    setTurnError(null);
    const failedTurn = failedTurnRef.current;
    switch (failedTurn?.kind) {
      case 'regenerate':
        handleRegenerate();
        return;
      case 'edit':
        handleEditPrompt(failedTurn.messageId, failedTurn.text);
        return;
      case 'send':
        if (useChatStore.getState().prompt === failedTurn.request.text) setPrompt('');
        sendRequest(failedTurn.request);
        return;
    }

    // Fallback: send the current composer text, else resend the last user turn
    const currentPrompt = useChatStore.getState().prompt.trim();
    if (currentPrompt) {
      setPrompt('');
      handleSend(currentPrompt);
    } else if (lastUserMessage?.content) {
      handleSend(lastUserMessage.content);
    }
  }, [handleEditPrompt, handleRegenerate, handleSend, lastUserMessage, sendRequest, setPrompt]);

  return {
    messages,
    turnError,
    turnErrorDetails,
    setTurnError,
    handleSend,
    handleEditPrompt,
    handleRegenerate,
    handleRetry,
    handleShowVersion,
    switchingVersion
  };
};
