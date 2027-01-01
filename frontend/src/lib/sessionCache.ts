import type { QueryClient } from '@tanstack/react-query';
import type { ChatSession, TurnUsage } from '../types/api';
import type { AttachmentLike, MemoryUsedLike, RawToolInput } from './inspector';

export interface TurnCacheMessageInput {
  id: string;
  content: string;
  versions?: string[];
  tools: RawToolInput[];
  images: string[];
  model?: string | null;
  interrupted?: boolean;
  stopReason?: string | null;
  reasoning?: string | null;
  reasoningDurationMs?: number | null;
  createdAt: string;
}

export interface TurnCacheSnapshot {
  usage?: TurnUsage | null;
  memoriesUsed?: MemoryUsedLike[];
}

export interface WriteTurnToCacheOptions {
  queryClient: QueryClient | null | undefined;
  sessionId: string | null | undefined;
  newMsg: TurnCacheMessageInput;
  text: string;
  attachmentMetas?: AttachmentLike[];
  userMsgId: string;
  snapshot?: TurnCacheSnapshot;
  truncateFromMessageId?: string | null;
  skipSaveUserMessage?: boolean;
  title?: string | null;
}

interface SessionQueryData {
  session?: ChatSession;
  messages?: Array<{
    id: string;
    role: string;
    content: string;
    versions?: string[];
    metadata?: Record<string, unknown>;
    created_at?: string;
  }>;
}

/**
 * Write a completed turn into the TanStack Query cache immediately so the
 * transcript does not flash or get stomped by an in-flight refetch.
 */
export const writeTurnToCache = ({
  queryClient,
  sessionId,
  newMsg,
  text,
  attachmentMetas = [],
  userMsgId,
  snapshot = {},
  truncateFromMessageId = null,
  skipSaveUserMessage = false,
  title: generatedTitle = null
}: WriteTurnToCacheOptions): void => {
  if (!queryClient || !sessionId) return;

  queryClient.setQueryData<SessionQueryData>(['session', sessionId], (old) => {
    const prev = old?.messages || [];
    const title = generatedTitle || old?.session?.title || text.slice(0, 30) || 'Chat';
    const baseMsgs = truncateFromMessageId
      ? (() => {
          const cut = prev.findIndex((m) => m.id === truncateFromMessageId);
          return cut >= 0 ? prev.slice(0, cut) : prev;
        })()
      : prev;

    const modelEntry = {
      id: newMsg.id,
      role: 'model',
      content: newMsg.content,
      ...(newMsg.versions && { versions: newMsg.versions }),
      metadata: {
        tools: newMsg.tools,
        images: newMsg.images,
        model: newMsg.model,
        usage: snapshot.usage || null,
        memories_used: snapshot.memoriesUsed || [],
        interrupted: Boolean(newMsg.interrupted),
        stop_reason: newMsg.stopReason || null,
        ...(newMsg.reasoning
          ? {
              reasoning: newMsg.reasoning,
              ...(newMsg.reasoningDurationMs != null
                ? { reasoning_duration_ms: newMsg.reasoningDurationMs }
                : {})
            }
          : {})
      },
      created_at: newMsg.createdAt
    };

    const messages = [...baseMsgs];
    if (!skipSaveUserMessage && !messages.some((message) => message.id === userMsgId)) {
      messages.push({
        id: userMsgId,
        role: 'user',
        content: text,
        metadata: attachmentMetas.length
          ? { attachment: attachmentMetas[0], attachments: attachmentMetas }
          : {},
        created_at: new Date().toISOString()
      });
    }

    const modelIndex = messages.findIndex((message) => message.id === modelEntry.id);
    if (modelIndex === -1) {
      messages.push(modelEntry);
    } else {
      const existing = messages[modelIndex];
      messages[modelIndex] = {
        ...existing,
        ...modelEntry,
        created_at: existing.created_at ?? modelEntry.created_at,
        metadata: { ...existing.metadata, ...modelEntry.metadata }
      };
    }

    return {
      session: old?.session
        ? { ...old.session, ...(generatedTitle ? { title: generatedTitle } : {}) }
        : { id: sessionId, title },
      messages
    };
  });
};
