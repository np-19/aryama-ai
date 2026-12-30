import type { TurnUsage } from '../types/api';
import {
  normalizeTurnUsage,
  type AttachmentLike,
  type NormalizedTool,
  type NormalizedTurnUsage,
  type RawToolInput
} from './inspector';

export const createId = (): string =>
  typeof crypto !== 'undefined' && crypto.randomUUID
    ? crypto.randomUUID()
    : `turn-${Date.now()}-${Math.random().toString(16).slice(2)}`;

export const normalizeTool = (tool: RawToolInput | null | undefined, index: number): NormalizedTool => {
  const resultObj =
    tool?.result && typeof tool.result === 'object' && !Array.isArray(tool.result)
      ? (tool.result as Record<string, unknown>)
      : null;
  const firstArrItem =
    Array.isArray(tool?.result) && tool.result[0] && typeof tool.result[0] === 'object'
      ? (tool.result[0] as Record<string, unknown>)
      : null;

  return {
    id: tool?.id || `history-tool-${index}`,
    name: tool?.tool || tool?.name || 'tool',
    engine:
      tool?.engine ||
      (typeof firstArrItem?.engine === 'string' ? firstArrItem.engine : null) ||
      (typeof resultObj?.engine === 'string' ? resultObj.engine : null) ||
      null,
    args: tool?.args || {},
    result: tool?.result ?? null,
    status:
      tool?.status === 'error'
        ? 'failed'
        : tool?.status === 'running' || tool?.status === 'success'
          ? 'completed'
          : tool?.status || 'completed',
    duration_ms: tool?.duration_ms ?? null
  };
};

export interface RawHistoryMetadata {
  display_content?: string;
  attachments?: AttachmentLike[];
  attachment?: AttachmentLike;
  reasoning?: string | null;
  reasoning_duration_ms?: number | null;
  tools?: RawToolInput[];
  images?: string[];
  duration_ms?: number | null;
  model?: string | null;
  usage?: TurnUsage | null;
  interrupted?: boolean;
  stop_reason?: string | null;
  [key: string]: unknown;
}

export interface RawHistoryMessage {
  id?: string;
  role: string;
  content?: string;
  versions?: string[];
  metadata?: RawHistoryMetadata | null;
  meta?: RawHistoryMetadata | null;
  created_at?: string | null;
  createdAt?: string | null;
}

export interface NormalizedHistoryMessage {
  id: string;
  versions?: string[];
  role: 'user' | 'model';
  content: string;
  rawContent?: string;
  attachments?: AttachmentLike[];
  reasoning?: string | null;
  reasoningDurationMs?: number | null;
  tools: NormalizedTool[];
  images: string[];
  createdAt: string | null;
  duration_ms?: number | null;
  model?: string | null;
  usage?: NormalizedTurnUsage | null;
  interrupted?: boolean;
  stopReason?: string | null;
}

// Ids of every version of this prompt or reply, oldest first; only sent when there are several.
const versionsFrom = (message: RawHistoryMessage): { versions?: string[] } =>
  Array.isArray(message.versions) && message.versions.length > 1 ? { versions: message.versions } : {};

const savedReplyText = (content: string | undefined): string =>
  (content || '').replace(/<tool_history>[\s\S]*?(?:<\/tool_history>|$)/g, '');

export const normalizeHistory = (messages: RawHistoryMessage[] = []): NormalizedHistoryMessage[] => {
  const result: NormalizedHistoryMessage[] = [];
  let runningChars = 0;
  let turnNumber = 0;
  for (let i = 0; i < messages.length; i++) {
    const current = messages[i];
    if (current.role === 'user') {
      turnNumber += 1;
      const userMeta = current.metadata || current.meta || {};
      const userText = userMeta.display_content || current.content || '';
      const rawAtts = Array.isArray(userMeta.attachments)
        ? userMeta.attachments
        : userMeta.attachment
          ? [userMeta.attachment]
          : [];
      runningChars += (current.content || userText).length;
      result.push({
        id: current.id || `history-user-${i}`,
        ...versionsFrom(current),
        role: 'user',
        content: userText,
        rawContent: current.content || userText,
        attachments: rawAtts,
        tools: [],
        images: [],
        createdAt: current.created_at || current.createdAt || null
      });

      const next = messages[i + 1];
      if (next && (next.role === 'model' || next.role === 'assistant')) {
        const nextMeta = next.metadata || next.meta || {};
        const modelText = savedReplyText(next.content);
        const usage = normalizeTurnUsage({
          rawUsage: nextMeta.usage || null,
          runningInputChars: runningChars + 1200,
          outputChars: modelText.length,
          modelId: nextMeta.model || null,
          turnNumber,
          isLive: false
        });
        runningChars += modelText.length;
        result.push({
          id: next.id || `history-model-${i + 1}`,
          ...versionsFrom(next),
          role: 'model',
          content: modelText,
          reasoning: nextMeta.reasoning || null,
          reasoningDurationMs: nextMeta.reasoning_duration_ms ?? null,
          tools: Array.isArray(nextMeta.tools)
            ? nextMeta.tools.map(normalizeTool)
            : [],
          images: Array.isArray(nextMeta.images) ? nextMeta.images : [],
          createdAt: next.created_at || next.createdAt || null,
          duration_ms: nextMeta.duration_ms ?? null,
          model: nextMeta.model || null,
          usage,
          interrupted: Boolean(nextMeta.interrupted),
          stopReason: nextMeta.stop_reason || null
        });
        i++; // skip next as it is paired
      }
    } else if (current.role === 'model' || current.role === 'assistant') {
      const currentMeta = current.metadata || current.meta || {};
      result.push({
        id: current.id || `history-model-${i}`,
        ...versionsFrom(current),
        role: 'model',
        content: savedReplyText(current.content),
        reasoning: currentMeta.reasoning || null,
        reasoningDurationMs: currentMeta.reasoning_duration_ms ?? null,
        tools: Array.isArray(currentMeta.tools)
          ? currentMeta.tools.map(normalizeTool)
          : [],
        images: Array.isArray(currentMeta.images) ? currentMeta.images : [],
        createdAt: current.created_at || current.createdAt || null,
        duration_ms: currentMeta.duration_ms ?? null,
        model: currentMeta.model || null,
        usage: null,
        interrupted: Boolean(currentMeta.interrupted),
        stopReason: currentMeta.stop_reason || null
      });
    }
  }
  return result;
};
