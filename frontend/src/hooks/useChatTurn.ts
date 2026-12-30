import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import type { ChatMessage, ModelSpec, TurnUsage } from '../types/api';
import { selectedModelForSpace } from './useComposerModel';
import { useAuthStore } from '../store/useAuthStore';
import { usePreferencesStore, type PreferencesData } from '../store/usePreferencesStore';
import { useChatStore, type StagedAttachment, type StreamingTool } from '../store/useChatStore';
import { clearGuestSessionId, getGuestSessionId } from '../lib/api';
import { QUICK_CHAT_PATH } from '../lib/constants';
import { isAbortError, normalizeError } from '../lib/errors';
import { streamChatResponse } from '../lib/stream';

export interface TurnErrorDetails {
  retryable: boolean;
  requestId: string | null;
}
import { normalizeTurnUsage, type MemoryUsedLike } from '../lib/inspector';
import {
  createId,
  normalizeHistory,
  type NormalizedHistoryMessage,
  type RawHistoryMessage
} from '../lib/messages';
import { writeTurnToCache } from '../lib/sessionCache';
import { useShowVersion } from './useSessions';

export interface TurnAttachmentInput {
  file?: File;
  name?: string;
  size?: number | null;
  isImage?: boolean;
  is_image?: boolean;
  url?: string | null;
  previewFile?: File | null;
}

export interface ChatTurnOptions {
  truncateFromMessageId?: string | null;
  skipSaveUserMessage?: boolean;
  isRetry?: boolean;
  temporaryMemory?: boolean;
  earlier?: NormalizedHistoryMessage[] | null;
}

export type ChatTurnAttachment = File | TurnAttachmentInput | StagedAttachment;

export interface FailedTurnState {
  regenerate?: boolean;
  edit?: { messageId: string; text: string };
  text?: string;
  attachments?: TurnAttachmentInput[];
  userMsgId?: string;
}

export interface UseChatTurnParams {
  sessionId: string | null;
  activeSpaceId: string | null;
  authenticated: boolean;
  history: Array<RawHistoryMessage | ChatMessage> | undefined;
}

export interface UseChatTurnResult {
  messages: NormalizedHistoryMessage[];
  turnError: string | null;
  turnErrorDetails: TurnErrorDetails | null;
  setTurnError: React.Dispatch<React.SetStateAction<string | null>>;
  handleSend: (
    text: string,
    attachmentsOrFile?: ChatTurnAttachment | ChatTurnAttachment[],
    options?: { truncateFromMessageId?: string | null; temporaryMemory?: boolean }
  ) => boolean;
  handleEditPrompt: (messageId: string, nextContent: string) => void;
  handleRegenerate: () => void;
  handleRetry: () => void;
  handleShowVersion: (messageId: string) => void;
  switchingVersion: boolean;
}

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
  const navigate = useNavigate();
  const location = useLocation();
  const queryClient = useQueryClient();

  const startTurn = useChatStore((state) => state.startTurn);
  const appendToken = useChatStore((state) => state.appendToken);
  const addToolStart = useChatStore((state) => state.addToolStart);
  const addToolEnd = useChatStore((state) => state.addToolEnd);
  const addImage = useChatStore((state) => state.addImage);
  const setCurrentUsage = useChatStore((state) => state.setCurrentUsage);
  const setAbortController = useChatStore((state) => state.setAbortController);
  const resetTurn = useChatStore((state) => state.resetTurn);
  const getTurnSnapshot = useChatStore((state) => state.getTurnSnapshot);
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
  const stoppedPrompt = useRef<string | null>(null);
  const { mutate: showVersion, isPending: switchingVersion } = useShowVersion();

  const handleShowVersion = useCallback(
    (messageId: string) => {
      if (useChatStore.getState().isStreaming || !sessionId) return;
      stoppedPrompt.current = null;
      showVersion({ sessionId, messageId });
    },
    [sessionId, showVersion]
  );

  useEffect(() => {
    if (previousPath.current === location.pathname) return;
    previousPath.current = location.pathname;

    const openingSavedChat = acknowledgedPath.current === location.pathname;
    acknowledgedPath.current = null;
    if (openingSavedChat) return;

    activeTurnRef.current = null;
    failedTurnRef.current = null;
    stoppedPrompt.current = null;
    const store = useChatStore.getState();
    if (store.isStreaming) {
      store.abortStream();
      store.resetTurn();
    }
    setMessages([]);
    setTurnError(null);
  }, [location.pathname]);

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
    if (stoppedPrompt.current) {
      const promptIndex = normalized.findIndex((message) => message.id === stoppedPrompt.current);
      const reply = promptIndex >= 0 ? normalized[promptIndex + 1] : null;
      // A request started mid-stream can return before the stopped reply is persisted.
      if (reply?.stopReason !== 'stopped') return;
      stoppedPrompt.current = null;
    }
    if (normalized.length > 0) {
      setMessages(normalized);
      setTurnError(null);
    }
  }, [history, location.pathname]);

  const runTurn = useCallback(
    async (
      text: string,
      attachmentsOrFile: ChatTurnAttachment | ChatTurnAttachment[] = [],
      turnId: string,
      userMsgId: string,
      options: ChatTurnOptions = {}
    ): Promise<void> => {
      const {
        truncateFromMessageId = null,
        skipSaveUserMessage = false,
        isRetry = false,
        // The thread before an edit or regenerate, to go back to if no answer comes.
        earlier = null
      } = options;
      const previousReply = skipSaveUserMessage ? earlier?.at(-1) : null;
      const chatSettings = useChatStore.getState();
      const accountId = authenticated ? useAuthStore.getState().user?.id : null;
      const models = queryClient.getQueryData<ModelSpec[]>(['models', accountId ?? 'guest']);
      const explicitModel = selectedModelForSpace(chatSettings, activeSpaceId);
      const activeModel =
        (explicitModel && (!models || models.some((model) => model.id === explicitModel))
          ? explicitModel
          : null) ??
        (previousReply?.model?.startsWith('connected:') ? previousReply.model : null);
      const thinking =
        chatSettings.thinkingOverride ?? (authenticated ? null : chatSettings.thinkingMode);
      let effectiveModel = activeModel;
      let currentSessionId = sessionId;
      const createdSession = !sessionId;
      let resolvedUserMsgId = userMsgId;
      let resolvedModelMsgId: string | null = null;
      let generatedTitle: string | null = null;
      const targetSpaceId = activeSpaceId;
      let completed = false;
      let duration: number | null = null;
      let stopReason: string | null = null;
      const isActive = () => activeTurnRef.current === turnId;

      const rawList = Array.isArray(attachmentsOrFile)
        ? attachmentsOrFile
        : attachmentsOrFile
          ? [attachmentsOrFile]
          : [];

      const normalizedAttachments: TurnAttachmentInput[] = rawList.map((item) =>
        item instanceof File
          ? {
              file: item,
              name: item.name,
              size: item.size,
              isImage: item.type?.startsWith('image/')
            }
          : item
      );

      let attachmentMetas: Array<{
        filename: string;
        name: string;
        size: number | null;
        is_image: boolean;
        isImage: boolean;
      }> = normalizedAttachments.map((att) => ({
        filename: att.name || att.file?.name || 'file',
        name: att.name || att.file?.name || 'file',
        size: att.size ?? att.file?.size ?? null,
        is_image: Boolean(att.isImage ?? att.is_image ?? att.file?.type?.startsWith('image/')),
        isImage: Boolean(att.isImage ?? att.is_image ?? att.file?.type?.startsWith('image/'))
      }));

      const controller = new AbortController();
      acknowledgedPath.current = null;
      stoppedPrompt.current = null;
      activeTurnRef.current = turnId;
      startTurn(
        text,
        attachmentMetas.map((att, idx) => ({
          id: `${turnId}-att-${idx}`,
          ...att,
          size: att.size ?? undefined
        }))
      );
      setAbortController(controller);

      try {
        const result = await streamChatResponse({
          prompt: text,
          temporaryMemory: options.temporaryMemory,
          sessionId: currentSessionId,
          spaceId: currentSessionId ? null : targetSpaceId,
          model: activeModel,
          thinking,
          attachments: normalizedAttachments,
          truncateFromMessageId,
          skipSaveUserMessage,
          isRetry,
          signal: controller.signal,
          onEvent: (event) => {
            if (!isActive()) return;

            if (event.type === 'session_init') {
              currentSessionId = event.session_id ?? null;
              if (accountId && event.preferences) {
                usePreferencesStore
                  .getState()
                  .applyChatPreferences(accountId, event.preferences as Partial<PreferencesData>);
              } else if (!authenticated && !skipSaveUserMessage) {
                useChatStore.getState().saveGuestChoices(activeModel, thinking);
              }
              const savedAttachments = Array.isArray(event.attachments)
                ? (event.attachments as typeof attachmentMetas)
                : null;
              if (savedAttachments) attachmentMetas = savedAttachments;
              if (
                event.user_message_id &&
                (event.user_message_id !== resolvedUserMsgId || savedAttachments)
              ) {
                const serverUserMsgId = event.user_message_id;
                const prevClientMsgId = resolvedUserMsgId;
                resolvedUserMsgId = serverUserMsgId;
                setMessages((previous) =>
                  previous.map((m) =>
                    m.id === prevClientMsgId
                      ? {
                          ...m,
                          id: serverUserMsgId,
                          attachments: savedAttachments
                            ? savedAttachments.map((a) => ({
                                ...a,
                                size: a.size ?? undefined
                              }))
                            : m.attachments
                        }
                      : m
                  )
                );
              }
              useChatStore.getState().setActiveSessionId(event.session_id ?? null);
              if (!sessionId && event.session_id) {
                const targetPath = authenticated
                  ? `/c/${event.session_id}`
                  : `/uc/${event.session_id}`;
                acknowledgedPath.current = targetPath;
                navigate(targetPath, { state: { spaceId: targetSpaceId } });
                void queryClient.invalidateQueries({ queryKey: ['sessions'] });
              }
            } else if (event.type === 'init') {
              effectiveModel = (event.model as string | undefined) || effectiveModel;
            } else if (event.type === 'memory_context') {
              useChatStore
                .getState()
                .setCurrentMemoriesUsed((event.memories as MemoryUsedLike[] | undefined) || []);
            } else if (event.type === 'memory_updated') {
              const eventResult = event.result as { status?: string; error?: string } | undefined;
              const isRemoved =
                event.tool === 'forget_fact' ||
                (eventResult?.status ? ['ERASED', 'DEACTIVATED'].includes(eventResult.status) : false);
              if (eventResult?.status === 'PENDING') toast.info('Checking memory before saving.');
              else if (eventResult?.error) toast.error(eventResult.error);
              else if (isRemoved) toast.success('Memory removed.');
              else if (eventResult?.status === 'SAVED') toast.success('Memory updated.');
              void queryClient.invalidateQueries({ queryKey: ['memories'] });
            } else if (event.type === 'space_progress_updated') {
              const eventSpaceId = typeof event.space_id === 'string' && event.space_id ? event.space_id : targetSpaceId;
              const eventResult = event.result as { count?: number } | undefined;
              if (eventResult?.count && eventResult.count > 0) {
                toast.success('Space progress updated.');
              }
              if (eventSpaceId) {
                void queryClient.invalidateQueries({ queryKey: ['space-progress', eventSpaceId] });
                void queryClient.invalidateQueries({ queryKey: ['space-memory', eventSpaceId] });
              }
            } else if (event.type === 'tool_start') {
              addToolStart({
                tool: String(event.tool || ''),
                args: (event.args as Record<string, unknown> | undefined) || {}
              });
            } else if (event.type === 'ui_stream' && typeof event.code === 'string' && event.code) {
              useChatStore.getState().updateStreamingUI({
                id: String(event.id || ''),
                tier: typeof event.tier === 'string' ? event.tier : 'svg',
                title: typeof event.title === 'string' ? event.title : 'Visual diagram',
                code: event.code
              });
            } else if (event.type === 'tool_end') {
              addToolEnd({
                tool: String(event.tool || ''),
                engine: typeof event.engine === 'string' ? event.engine : null,
                result: event.result,
                duration_ms: typeof event.duration_ms === 'number' ? event.duration_ms : null,
                error: event.error
              });
              if (event.tool === 'remember_fact' || event.tool === 'forget_fact') {
                void queryClient.invalidateQueries({ queryKey: ['memories'] });
              } else if (event.tool === 'update_space_progress') {
                void queryClient.invalidateQueries({ queryKey: ['space-progress'] });
                void queryClient.invalidateQueries({ queryKey: ['space-memory'] });
              }
            } else if (event.type === 'token') {
              appendToken(event.text || '');
            } else if (event.type === 'reasoning') {
              useChatStore.getState().appendReasoning(event.text || '');
            } else if (event.type === 'replace_text') {
              useChatStore.getState().replaceStreamingContent(event.text || '');
            } else if (
              event.type === 'artifact' &&
              event.artifact_type === 'image' &&
              typeof event.url === 'string' &&
              event.url
            ) {
              addImage(event.url);
            } else if (event.type === 'usage' && event.usage) {
              setCurrentUsage(event.usage as TurnUsage);
            } else if (event.type === 'done') {
              completed = true;
              effectiveModel = (event.model as string | undefined) || effectiveModel;
              duration = typeof event.duration_ms === 'number' ? event.duration_ms : null;
              if (event.message_id) resolvedModelMsgId = event.message_id;
              if (event.title) generatedTitle = event.title;
              stopReason = event.stop_reason || null;
              if (event.usage) setCurrentUsage(event.usage as TurnUsage);
            } else if (event.type === 'error') {
              const msg =
                (typeof event.message === 'string' && event.message) ||
                'The agent encountered an error.';
              setTurnErrorDetails({
                retryable: typeof event.retryable === 'boolean' ? event.retryable : true,
                requestId: typeof event.request_id === 'string' && event.request_id ? event.request_id : null
              });
              setTurnError(msg);
            }
          }
        });

        if (result.completed) {
          completed = true;
        } else if (!result.error && !controller.signal.aborted && isActive()) {
          const msg = 'The connection was interrupted before the response completed.';
          console.error('[chat-turn] stream ended before completion:', { sessionId: currentSessionId, model: effectiveModel });
          setTurnErrorDetails({ retryable: true, requestId: null });
          setTurnError(msg);
        }
      } catch (error) {
        if (!isAbortError(error) && isActive()) {
          const normalized = normalizeError(error, 'The request failed.');
          console.error('[chat-turn] request failed:', { sessionId: currentSessionId, model: effectiveModel, error });
          setTurnErrorDetails({
            retryable: normalized.retryable,
            requestId: normalized.requestId
          });
          setTurnError(normalized.message);
        }
      } finally {
        const currentTurn = activeTurnRef.current;
        const isCurrent = currentTurn === turnId;
        const shouldReset = isCurrent || currentTurn === null;
        const snapshot = isCurrent ? getTurnSnapshot() : null;
        const hasReply = Boolean(snapshot && (snapshot.content.trim() || snapshot.images.length));
        const hasContent = hasReply || Boolean(!previousReply && snapshot?.tools.length);

        if (isCurrent) {
          if (completed && hasContent && snapshot && (!previousReply || resolvedModelMsgId)) {
            failedTurnRef.current = null;
            const replaced = previousReply?.id === resolvedModelMsgId ? previousReply : null;
            const newMsg: NormalizedHistoryMessage = {
              id: resolvedModelMsgId || createId(),
              ...(replaced?.versions && { versions: replaced.versions }),
              role: 'model',
              content: snapshot.content,
              reasoning: snapshot.reasoning || null,
              reasoningDurationMs: snapshot.reasoningDurationMs ?? null,
              tools: snapshot.tools as NormalizedHistoryMessage['tools'],
              images: snapshot.images,
              usage: normalizeTurnUsage({
                rawUsage: snapshot.usage || null,
                runningInputChars: text.length + 1200,
                outputChars: (snapshot.content || '').length,
                modelId: effectiveModel,
                isLive: false
              }),
              createdAt: replaced?.createdAt || new Date().toISOString(),
              duration_ms: duration,
              // Cut off by the backend: it hit the output cap or was looping.
              interrupted: Boolean(stopReason),
              stopReason,
              model: effectiveModel
            };
            setMessages((previous) => [...previous, newMsg]);

            writeTurnToCache({
              queryClient,
              sessionId: currentSessionId,
              newMsg: {
                id: newMsg.id,
                content: newMsg.content,
                versions: newMsg.versions,
                tools: snapshot.tools as StreamingTool[],
                images: snapshot.images,
                model: effectiveModel,
                interrupted: newMsg.interrupted,
                stopReason: newMsg.stopReason,
                reasoning: newMsg.reasoning,
                reasoningDurationMs: newMsg.reasoningDurationMs,
                createdAt: newMsg.createdAt || new Date().toISOString()
              },
              text,
              attachmentMetas: attachmentMetas.map((a) => ({
                ...a,
                size: a.size ?? undefined
              })),
              userMsgId: resolvedUserMsgId,
              snapshot,
              truncateFromMessageId,
              skipSaveUserMessage,
              title: generatedTitle
            });

            if (currentSessionId) {
              void queryClient.invalidateQueries({ queryKey: ['session', currentSessionId] });
              if (targetSpaceId) {
                void queryClient.invalidateQueries({ queryKey: ['space-progress', targetSpaceId] });
                void queryClient.invalidateQueries({ queryKey: ['space-memory', targetSpaceId] });
              }
              if (createdSession && !generatedTitle) {
                const savedSessionId = currentSessionId;
                const savedSpaceId = targetSpaceId;
                window.setTimeout(() => {
                  void queryClient.invalidateQueries({ queryKey: ['session', savedSessionId] });
                  void queryClient.invalidateQueries({ queryKey: ['sessions'] });
                  if (savedSpaceId) {
                    void queryClient.invalidateQueries({ queryKey: ['spaces'] });
                    void queryClient.invalidateQueries({ queryKey: ['space', savedSpaceId] });
                  }
                }, 2500);
              }
            }
            void queryClient.invalidateQueries({ queryKey: ['usage'] });
          } else if (earlier && (!hasContent || (previousReply && !controller.signal.aborted))) {
            // A failed regeneration keeps the last saved reply, even if some tokens arrived.
            setMessages(earlier);
            if (controller.signal.aborted) {
              failedTurnRef.current = null;
              toast.info(
                previousReply
                  ? 'Stopped. Your previous reply is back.'
                  : 'Stopped. The earlier version is back.'
              );
            } else {
              if (completed && hasContent) setTurnError('Could not save the regenerated reply.');
              failedTurnRef.current = skipSaveUserMessage
                ? { regenerate: true }
                : truncateFromMessageId
                  ? { edit: { messageId: truncateFromMessageId, text } }
                  : null;
            }
          } else if (controller.signal.aborted && (snapshot?.content.trim() || skipSaveUserMessage)) {
            // Stopped after text arrived (or while regenerating an existing message):
            // keep what came so far, marked stopped. The backend saves the same reply.
            stoppedPrompt.current = resolvedUserMsgId;
            failedTurnRef.current = null;
            setMessages((previous) => [
              ...previous,
              {
                id: previousReply?.id || createId(),
                ...(previousReply?.versions && { versions: previousReply.versions }),
                role: 'model',
                content: snapshot?.content || '',
                reasoning: snapshot?.reasoning || null,
                reasoningDurationMs: snapshot?.reasoningDurationMs ?? null,
                tools: (snapshot?.tools || []) as NormalizedHistoryMessage['tools'],
                images: snapshot?.images || [],
                usage: null,
                createdAt: previousReply?.createdAt || new Date().toISOString(),
                duration_ms: null,
                interrupted: true,
                stopReason: 'stopped',
                model: effectiveModel
              }
            ]);
            // Pick up the saved reply's real id once the backend has stored it.
            if (currentSessionId) {
              const savedSessionId = currentSessionId;
              setTimeout(() => {
                if (!useChatStore.getState().isStreaming) {
                  void queryClient.invalidateQueries({ queryKey: ['session', savedSessionId] });
                }
              }, 1500);
            }
          } else if (controller.signal.aborted) {
            // Stopped before any text: undo the message and put it back in the
            // composer. The backend deletes it (and the empty session if brand new).
            failedTurnRef.current = null;
            setMessages((previous) => previous.filter((m) => m.id !== resolvedUserMsgId));
            setPrompt(text);
            if (createdSession && currentSessionId) {
              useChatStore.getState().setActiveSessionId(null);
              if (!authenticated && getGuestSessionId() === currentSessionId) {
                clearGuestSessionId();
              }
              queryClient.removeQueries({ queryKey: ['session', currentSessionId] });
              const returnPath = targetSpaceId ? `/s/${targetSpaceId}` : QUICK_CHAT_PATH;
              acknowledgedPath.current = returnPath;
              navigate(returnPath, { replace: true });
            }
            toast.info('Stopped. Your message is back in the composer.');
          } else if (!skipSaveUserMessage && (!completed || !hasContent)) {
            // Failed before completing: move the message out of the thread and back into
            // the composer. The backend has dropped it (and the empty session if brand new).
            // Retry still resends it, attachments included.
            failedTurnRef.current = { text, attachments: normalizedAttachments };
            setMessages((previous) => previous.filter((m) => m.id !== resolvedUserMsgId));
            setPrompt(text);
            if (createdSession && currentSessionId && !completed) {
              useChatStore.getState().setActiveSessionId(null);
              if (!authenticated && getGuestSessionId() === currentSessionId) {
                clearGuestSessionId();
              }
              queryClient.removeQueries({ queryKey: ['session', currentSessionId] });
              const returnPath = targetSpaceId ? `/s/${targetSpaceId}` : QUICK_CHAT_PATH;
              acknowledgedPath.current = returnPath;
              navigate(returnPath, { replace: true });
            }
          } else {
            // If the answer never arrived, remember this exact turn so Retry
            // resends it instead of an older message.
            failedTurnRef.current = {
              text,
              attachments: normalizedAttachments,
              userMsgId: resolvedUserMsgId
            };
            setPrompt(text);
            if (!completed) {
              toast.info('Generation stopped.');
            } else {
              toast.error('No answer received.');
            }
          }

          void queryClient.invalidateQueries({ queryKey: ['sessions'] });
          if (targetSpaceId) {
            void queryClient.invalidateQueries({ queryKey: ['spaces'] });
            void queryClient.invalidateQueries({ queryKey: ['space', targetSpaceId] });
          }
          activeTurnRef.current = null;
        }

        if (shouldReset) {
          resetTurn();
          setAbortController(null);
        }
      }
    },
    [
      activeSpaceId,
      addImage,
      addToolEnd,
      addToolStart,
      appendToken,
      authenticated,
      getTurnSnapshot,
      navigate,
      queryClient,
      resetTurn,
      sessionId,
      setAbortController,
      setCurrentUsage,
      setPrompt,
      startTurn
    ]
  );

  const handleSend = useCallback(
    (
      text: string,
      attachmentsOrFile: ChatTurnAttachment | ChatTurnAttachment[] = [],
      options: { truncateFromMessageId?: string | null; temporaryMemory?: boolean } = {}
    ): boolean => {
      let truncateFromMessageId = options.truncateFromMessageId || null;
      if (useChatStore.getState().isStreaming) return false;

      // The last turn got no answer: its message is still in the thread and its text is
      // back in the composer. Sending again replaces that unanswered message instead of
      // stacking a copy under it. The backend may already have saved it, so truncate
      // from it there too (a client-only id matches nothing and is ignored).
      const failedTurn = failedTurnRef.current;
      failedTurnRef.current = null;
      let isRetry = false;
      if (failedTurn?.userMsgId) {
        const failedId = failedTurn.userMsgId;
        setMessages((previous) => {
          const idx = previous.findIndex((m) => m.id === failedId);
          return idx < 0 ? previous : previous.slice(0, idx);
        });
        truncateFromMessageId = truncateFromMessageId || failedId;
        isRetry = true;
      }

      const normalizedAtts = Array.isArray(attachmentsOrFile)
        ? attachmentsOrFile
        : attachmentsOrFile
          ? [attachmentsOrFile]
          : [];
      const displayAtts = normalizedAtts.map((att) => {
        if (att instanceof File) {
          return {
            filename: att.name || 'file',
            size: att.size ?? null,
            is_image: Boolean(att.type?.startsWith('image/')),
            url: null,
            previewFile: att
          };
        }
        return {
          filename: att.name || att.file?.name || 'file',
          size: att.size ?? att.file?.size ?? null,
          is_image: Boolean(att.isImage ?? att.is_image ?? att.file?.type?.startsWith('image/')),
          url: (typeof att.url === 'string' ? att.url : null) || null,
          previewFile: att.file || null
        };
      });

      setTurnError(null);
      const userMsgId = createId();
      setMessages((previous) => [
        ...previous,
        {
          id: userMsgId,
          role: 'user',
          content: text,
          attachments: displayAtts.map((a) => ({
            ...a,
            size: a.size ?? undefined
          })),
          tools: [],
          images: [],
          createdAt: new Date().toISOString()
        }
      ]);

      const turnId = createId();
      void runTurn(text, attachmentsOrFile, turnId, userMsgId, {
        temporaryMemory: options.temporaryMemory,
        truncateFromMessageId,
        isRetry
      });
      return true;
    },
    [runTurn]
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
      void runTurn(trimmed, [], turnId, newUserMsgId, {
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
      lastUserMessage.rawContent || lastUserMessage.content,
      [],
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
    if (failedTurn?.regenerate) {
      handleRegenerate();
      return;
    }
    if (failedTurn?.edit) {
      handleEditPrompt(failedTurn.edit.messageId, failedTurn.edit.text);
      return;
    }
    if (failedTurn?.text || (failedTurn?.attachments && failedTurn.attachments.length > 0)) {
      // If the composer still contains the restored failed prompt, clear it
      if (useChatStore.getState().prompt === failedTurn.text) {
        setPrompt('');
      }
      // handleSend replaces the failed message rather than appending a duplicate.
      handleSend(failedTurn.text || '', failedTurn.attachments || []);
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
  }, [handleEditPrompt, handleRegenerate, handleSend, lastUserMessage, setPrompt]);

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
