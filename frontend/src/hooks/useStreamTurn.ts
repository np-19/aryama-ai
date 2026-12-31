import { useCallback } from 'react';
import { useNavigate } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import type { ModelSpec } from '../types/api';
import { selectedModelForSpace } from './useComposerModel';
import { useAuthStore } from '../store/useAuthStore';
import { usePreferencesStore, type PreferencesData } from '../store/usePreferencesStore';
import { useChatStore } from '../store/useChatStore';
import { clearGuestSessionId, getGuestSessionId } from '../lib/api';
import { QUICK_CHAT_PATH } from '../lib/constants';
import { receiveTurn } from './receiveTurn';
import { type AttachmentLike } from '../lib/inspector';
import type { NormalizedHistoryMessage } from '../lib/messages';
import { attachmentMetadata } from './turnRequest';
import { resolveTurnOutcome } from './turnOutcome';
import { applyStreamEvent } from './turnEvents';
import { saveCompletedTurn, replyMessage } from './turnReply';
import {
  type TurnErrorDetails,
  type TurnRequest,
  type ChatTurnOptions,
  type FailedTurnState,
  type UseChatTurnParams,
  type UseChatTurnResult
} from './chatTurnTypes';

interface StreamParams extends Omit<UseChatTurnParams, 'history'> {
  setMessages: React.Dispatch<React.SetStateAction<NormalizedHistoryMessage[]>>;
  setTurnError: UseChatTurnResult['setTurnError'];
  setTurnErrorDetails: React.Dispatch<React.SetStateAction<TurnErrorDetails | null>>;
  activeTurnRef: React.RefObject<string | null>;
  failedTurnRef: React.RefObject<FailedTurnState | null>;
  acknowledgedPath: React.RefObject<string | null>;
  cancelRecovery: () => void;
  reconcile: (sessionId: string | null, promptId: string) => void;
}

export function useStreamTurn({
  sessionId, activeSpaceId, authenticated, setMessages, setTurnError, setTurnErrorDetails,
  activeTurnRef, failedTurnRef, acknowledgedPath, cancelRecovery, reconcile
}: StreamParams) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const startTurn = useChatStore((state) => state.startTurn);
  const setAbortController = useChatStore((state) => state.setAbortController);
  const resetTurn = useChatStore((state) => state.resetTurn);
  const getTurnSnapshot = useChatStore((state) => state.getTurnSnapshot);
  const setPrompt = useChatStore((state) => state.setPrompt);

  return useCallback(
    async (
      request: TurnRequest,
      turnId: string,
      userMsgId: string,
      options: ChatTurnOptions = {}
    ): Promise<void> => {
      const { text, attachments, temporaryMemory } = request;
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
      let currentSessionId = sessionId;
      const createdSession = !sessionId;
      let resolvedUserMsgId = userMsgId;
      const targetSpaceId = activeSpaceId;
      const isActive = () => activeTurnRef.current === turnId;

      let attachmentMetas: AttachmentLike[] = attachments.map(attachmentMetadata);
      const controller = new AbortController();
      acknowledgedPath.current = null;
      cancelRecovery();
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

      const {
        completed, effectiveModel, resolvedModelMsgId, generatedTitle, duration, stopReason
      } = await receiveTurn({
        prompt: text,
        temporaryMemory,
        sessionId: currentSessionId,
        spaceId: currentSessionId ? null : targetSpaceId,
        model: activeModel,
        thinking,
        attachments,
        truncateFromMessageId,
        skipSaveUserMessage,
        isRetry,
        signal: controller.signal,
      }, {
        active: isActive,
        error(message, details) {
          setTurnErrorDetails(details);
          setTurnError(message);
        },
        event(event) {
          if (event.type !== 'session_init') {
            applyStreamEvent(event, queryClient, targetSpaceId);
            return;
          }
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
                        : m.attachments?.map((a) => ({ ...a, uploading: false }))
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
        }
      });

      if (!isActive()) return;
      try {
        const snapshot = getTurnSnapshot();
        const aborted = controller.signal.aborted;
        const outcome = resolveTurnOutcome({
          snapshot, options, completed, aborted, messageId: resolvedModelMsgId
        });
        failedTurnRef.current = null;
        switch (outcome.kind) {
          case 'completed':
          case 'stopped': {
            const newMsg = replyMessage({
              snapshot, model: effectiveModel, id: resolvedModelMsgId, previousReply, text,
              duration, stopReason, stopped: outcome.kind === 'stopped'
            });
            setMessages((previous) => [...previous, newMsg]);
            if (outcome.kind === 'completed') {
              saveCompletedTurn({
                queryClient, currentSessionId, targetSpaceId, createdSession, generatedTitle,
                resolvedUserMsgId, newMsg, text, attachmentMetas, snapshot, options
              });
            } else {
              reconcile(currentSessionId, resolvedUserMsgId);
            }
            break;
          }
          case 'restore':
            setMessages(outcome.messages);
            if (aborted) {
              toast.info(previousReply ? 'Stopped. Your previous reply is back.' : 'Stopped. The earlier version is back.');
            } else {
              if (outcome.saveFailed) setTurnError('Could not save the regenerated reply.');
              if (skipSaveUserMessage) failedTurnRef.current = { kind: 'regenerate' };
              else if (truncateFromMessageId) {
                failedTurnRef.current = { kind: 'edit', messageId: truncateFromMessageId, text };
              }
            }
            break;
          case 'cancelled':
          case 'failed':
            if (outcome.kind === 'failed') failedTurnRef.current = { kind: 'send', request };
            else toast.info('Stopped. Your message is back in the composer.');
            setMessages((previous) => previous.filter((m) => m.id !== resolvedUserMsgId));
            setPrompt(text);
            if (createdSession && currentSessionId && (aborted || !completed)) {
              useChatStore.getState().setActiveSessionId(null);
              if (!authenticated && getGuestSessionId() === currentSessionId) clearGuestSessionId();
              queryClient.removeQueries({ queryKey: ['session', currentSessionId] });
              const returnPath = targetSpaceId ? `/s/${targetSpaceId}` : QUICK_CHAT_PATH;
              acknowledgedPath.current = returnPath;
              navigate(returnPath, { replace: true });
            }
            break;
          case 'unanswered':
            failedTurnRef.current = { kind: 'send', request, userMsgId: resolvedUserMsgId };
            setPrompt(text);
            if (!completed) toast.info('Generation stopped.');
            else toast.error('No answer received.');
            break;
        }

        void queryClient.invalidateQueries({ queryKey: ['sessions'] });
        if (attachments.length > 0) {
          void queryClient.invalidateQueries({ queryKey: ['files'] });
          void queryClient.invalidateQueries({ queryKey: ['files-summary'] });
        }
        if (targetSpaceId) {
          void queryClient.invalidateQueries({ queryKey: ['spaces'] });
          void queryClient.invalidateQueries({ queryKey: ['space', targetSpaceId] });
        }
      } finally {
        activeTurnRef.current = null;
        resetTurn();
      }
    },
    [
      activeSpaceId,
      authenticated,
      getTurnSnapshot,
      navigate,
      queryClient,
      resetTurn,
      sessionId,
      setAbortController,
      setPrompt,
      startTurn,
      setMessages, setTurnError, setTurnErrorDetails,
      activeTurnRef, failedTurnRef, acknowledgedPath, cancelRecovery, reconcile
    ]
  );

}
