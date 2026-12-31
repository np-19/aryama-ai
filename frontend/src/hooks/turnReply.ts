import type { QueryClient } from '@tanstack/react-query';
import type { TurnSnapshot } from '../store/useChatStore';
import { normalizeTurnUsage, type AttachmentLike } from '../lib/inspector';
import { createId, type NormalizedHistoryMessage } from '../lib/messages';
import { writeTurnToCache } from '../lib/sessionCache';
import type { ChatTurnOptions } from './chatTurnTypes';

interface ReplyInput {
  snapshot: TurnSnapshot;
  model: string | null;
  id: string | null;
  previousReply?: NormalizedHistoryMessage | null;
  duration: number | null;
  stopReason: string | null;
  text: string;
  stopped: boolean;
}

export function replyMessage({
  snapshot, model, id, previousReply, duration, stopReason, text, stopped
}: ReplyInput): NormalizedHistoryMessage {
  const replaced = stopped || previousReply?.id === id ? previousReply : null;
  return {
    id: (stopped ? previousReply?.id : id) || createId(),
    ...(replaced?.versions && { versions: replaced.versions }),
    role: 'model',
    content: snapshot.content,
    reasoning: snapshot.reasoning || null,
    reasoningDurationMs: snapshot.reasoningDurationMs,
    tools: snapshot.tools as NormalizedHistoryMessage['tools'],
    images: snapshot.images,
    usage: stopped ? null : normalizeTurnUsage({
      rawUsage: snapshot.usage,
      runningInputChars: text.length + 1200,
      outputChars: snapshot.content.length,
      modelId: model,
      isLive: false
    }),
    createdAt: replaced?.createdAt || new Date().toISOString(),
    duration_ms: stopped ? null : duration,
    interrupted: stopped || Boolean(stopReason),
    stopReason: stopped ? 'stopped' : stopReason,
    model
  };
}

interface CompletedTurn {
  queryClient: QueryClient;
  currentSessionId: string | null;
  targetSpaceId: string | null;
  createdSession: boolean;
  generatedTitle: string | null;
  resolvedUserMsgId: string;
  newMsg: NormalizedHistoryMessage;
  text: string;
  attachmentMetas: AttachmentLike[];
  snapshot: TurnSnapshot;
  options: ChatTurnOptions;
}

export function saveCompletedTurn({
  queryClient, currentSessionId, targetSpaceId, createdSession, generatedTitle, resolvedUserMsgId,
  newMsg, text, attachmentMetas, snapshot, options
}: CompletedTurn) {
  const { truncateFromMessageId, skipSaveUserMessage } = options;
  writeTurnToCache({
    queryClient,
    sessionId: currentSessionId,
    newMsg: {
      id: newMsg.id,
      content: newMsg.content,
      versions: newMsg.versions,
      tools: snapshot.tools,
      images: snapshot.images,
      model: newMsg.model,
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
}
