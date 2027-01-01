import type { TurnUsage } from '../types/api';
import { extractTurnSources } from './turnSources';

export { type ExtractTurnSourcesInput, extractTurnSources } from './turnSources';

export interface NormalizedTool {
  id: string;
  name: string;
  engine: string | null;
  args: Record<string, unknown>;
  result: unknown;
  status: string;
  duration_ms: number | null;
}

export interface TurnSource {
  id: string;
  kind: 'memory' | 'attachment' | 'rag' | 'web' | 'article';
  badge: string;
  title: string;
  subtitle: string;
  size?: number | null;
  isImage?: boolean;
  ocrUsed?: boolean;
  status?: string;
  content?: string;
  page?: number | string | null;
  score?: number | null;
  url?: string;
  engine?: string | null;
  turnNumber: number;
  isLive: boolean;
}

export interface NormalizedTurnUsage {
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  totalTokens: number;
  contextTokens: number | null;
  contextWindow: number;
  llmCalls: number;
  estimated: boolean;
  contextEstimated: boolean;
  model: string | null;
  turnNumber: number;
  isLive: boolean;
}

export interface InspectorTurn {
  id: string;
  turnNumber: number;
  prompt: string;
  createdAt?: string;
  tools: NormalizedTool[];
  sources: TurnSource[];
  usage: NormalizedTurnUsage | null;
  isLive: boolean;
  isStaged?: boolean;
}

export interface UsageSummary {
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  totalTokens: number;
  contextTokens: number;
  contextWindow: number;
  hasEstimated: boolean;
  latestIsLive: boolean;
}

export interface InspectorTimeline {
  turns: InspectorTurn[];
  sourceTurns: InspectorTurn[];
  usageTurns: InspectorTurn[];
  activityCount: number;
  sourcesCount: number;
  usageCount: number;
  usageSummary: UsageSummary;
}

export interface RawToolInput {
  id?: string;
  name?: string;
  tool?: string;
  engine?: string | null;
  args?: Record<string, unknown>;
  result?: unknown;
  status?: string;
  duration_ms?: number | null;
}

export interface AttachmentLike {
  name?: string;
  filename?: string;
  size?: number | null;
  isImage?: boolean;
  staged?: boolean;
  uploading?: boolean;
  ocr_used?: boolean;
}

export interface MemoryUsedLike {
  badge?: string;
  title?: string;
  subtitle?: string;
}

export interface MessageMetadataLike {
  tools?: RawToolInput[];
  usage?: TurnUsage | null;
  model?: string | null;
  memories_used?: MemoryUsedLike[];
  attachments?: AttachmentLike[];
  attachment?: AttachmentLike;
  [key: string]: unknown;
}

export const cleanTurnPrompt = (text: unknown): string => {
  if (!text) return '';
  const withoutDoc = String(text).replace(
    /<AttachedDocument name="([^"]+)">[\s\S]*?<\/AttachedDocument>\s*/g,
    ''
  );
  const cleaned = withoutDoc.replace(/\s+/g, ' ').trim();
  if (cleaned) return cleaned;
  const docMatch = String(text).match(/<AttachedDocument name="([^"]+)">/);
  return docMatch?.[1] ? `Attached: ${docMatch[1]}` : '';
};

const normalizeTool = (tool: RawToolInput, turnNumber: number, idx: number): NormalizedTool => {
  const resultObj =
    tool.result && typeof tool.result === 'object' && !Array.isArray(tool.result)
      ? (tool.result as Record<string, unknown>)
      : null;
  const firstArrItem =
    Array.isArray(tool.result) && tool.result[0] && typeof tool.result[0] === 'object'
      ? (tool.result[0] as Record<string, unknown>)
      : null;
  return {
    id: tool.id || `turn-${turnNumber}-tool-${idx}`,
    name: tool.name || tool.tool || 'tool',
    engine:
      tool.engine ||
      (typeof firstArrItem?.engine === 'string' ? firstArrItem.engine : null) ||
      (typeof resultObj?.engine === 'string' ? resultObj.engine : null) ||
      null,
    args: tool.args || {},
    result: tool.result ?? null,
    status:
      tool.status === 'error'
        ? 'failed'
        : tool.status === 'running' || tool.status === 'success' || tool.status === 'completed'
          ? tool.status === 'running'
            ? 'running'
            : 'completed'
          : tool.status || 'completed',
    duration_ms: tool.duration_ms ?? null
  };
};

export interface NormalizeTurnUsageInput {
  rawUsage?: TurnUsage | null;
  runningInputChars?: number;
  outputChars?: number;
  modelId?: string | null;
  contextWindow?: number;
  turnNumber?: number;
  isLive?: boolean;
}

export const normalizeTurnUsage = ({
  rawUsage = null,
  runningInputChars = 0,
  outputChars = 0,
  modelId = null,
  contextWindow = 131072,
  turnNumber = 1,
  isLive = false
}: NormalizeTurnUsageInput): NormalizedTurnUsage | null => {
  if (rawUsage && typeof rawUsage === 'object' && rawUsage.total_tokens !== undefined) {
    const inputTokens = Number(rawUsage.input_tokens || 0);
    const outputTokens = Number(rawUsage.output_tokens || 0);
    const cachedTokens = Number(rawUsage.cached_tokens || 0);
    const totalTokens = Number(rawUsage.total_tokens ?? inputTokens + outputTokens);
    const llmCalls = Number(rawUsage.llm_calls ?? 1);
    const canInferContext = Number(rawUsage.llm_calls) === 1 && !('context_tokens' in rawUsage);
    const contextTokens =
      rawUsage.context_tokens != null
        ? Number(rawUsage.context_tokens)
        : canInferContext
          ? totalTokens
          : null;
    return {
      inputTokens,
      outputTokens,
      cachedTokens,
      totalTokens,
      contextTokens,
      contextWindow: Number(rawUsage.context_window || contextWindow || 131072),
      llmCalls,
      estimated: Boolean(rawUsage.estimated),
      contextEstimated: Boolean(rawUsage.context_estimated ?? rawUsage.estimated),
      model: modelId || null,
      turnNumber,
      isLive
    };
  }

  if (!runningInputChars && !outputChars) return null;

  const inputTokens = runningInputChars > 0 ? Math.max(1, Math.round(runningInputChars / 4)) : 0;
  const outputTokens = outputChars > 0 ? Math.max(1, Math.round(outputChars / 4)) : 0;
  const totalTokens = inputTokens + outputTokens;

  return {
    inputTokens,
    outputTokens,
    cachedTokens: 0,
    totalTokens,
    contextTokens: totalTokens,
    contextWindow: Number(contextWindow || 131072),
    llmCalls: 1,
    estimated: true,
    contextEstimated: true,
    model: modelId || null,
    turnNumber,
    isLive
  };
};

export interface TimelineMessageLike {
  id?: string;
  role: string;
  content?: string;
  created_at?: string;
  createdAt?: string;
  metadata?: MessageMetadataLike | null;
  meta?: MessageMetadataLike | null;
}

export interface BuildInspectorTimelineInput {
  messages?: TimelineMessageLike[];
  isStreaming?: boolean;
  activePrompt?: string;
  streamingContent?: string;
  currentTools?: RawToolInput[];
  currentImages?: string[];
  currentMemoriesUsed?: MemoryUsedLike[];
  currentUsage?: TurnUsage | null;
  activeAttachments?: AttachmentLike[];
  attachments?: AttachmentLike[];
  activeAttachment?: AttachmentLike | null;
  imageAttachment?: AttachmentLike | null;
  selectedModel?: string | null;
  activeContextWindow?: number;
}

export function buildInspectorHistory(
  messages: NonNullable<BuildInspectorTimelineInput['messages']>,
  activeContextWindow: number,
) {
  const turns: InspectorTurn[] = [];
  let turnCount = 0;
  let runningChars = 0;

  for (let i = 0; i < messages.length; i += 1) {
    const msg = messages[i];
    if (msg.role === 'user') {
      turnCount += 1;
      const next = messages[i + 1];
      const modelMsg = next && next.role === 'model' ? next : null;
      const meta: MessageMetadataLike = modelMsg?.metadata || modelMsg?.meta || {};
      const userMeta: MessageMetadataLike = msg.metadata || msg.meta || {};
      const rawTools = Array.isArray(meta.tools) ? meta.tools : [];
      const turnId = msg.id || `turn-${turnCount}`;
      const tools = rawTools.map((t, idx) => normalizeTool(t, turnCount, idx));

      const userPromptText = msg.content || '';
      const modelText = modelMsg?.content || '';
      runningChars += userPromptText.length;

      const usage = modelMsg
        ? normalizeTurnUsage({
            rawUsage: meta.usage || null,
            runningInputChars: runningChars + 1200,
            outputChars: modelText.length,
            modelId: meta.model || null,
            contextWindow: activeContextWindow,
            turnNumber: turnCount,
            isLive: false
          })
        : null;

      runningChars += modelText.length;

      const sources = extractTurnSources({
        tools,
        userPrompt: userPromptText,
        userMeta,
        modelMeta: meta,
        turnNumber: turnCount,
        turnId,
        isLive: false
      });

      turns.push({
        id: turnId,
        turnNumber: turnCount,
        prompt: userPromptText,
        createdAt: msg.created_at || msg.createdAt,
        tools,
        sources,
        usage,
        isLive: false
      });

      if (modelMsg) i += 1;
    }
  }

  return { turns, runningChars };
}

export const buildInspectorTimeline = ({
  messages = [],
  isStreaming = false,
  activePrompt = '',
  streamingContent = '',
  currentTools = [],
  currentImages = [],
  currentMemoriesUsed = [],
  currentUsage = null,
  activeAttachments = [],
  attachments = [],
  activeAttachment = null,
  imageAttachment = null,
  selectedModel = null,
  activeContextWindow = 1048576
}: BuildInspectorTimelineInput, history = buildInspectorHistory(messages, activeContextWindow)): InspectorTimeline => {
  const turns = [...history.turns];
  const { runningChars } = history;


  const hasLiveTurn =
    isStreaming ||
    currentTools.length > 0 ||
    currentImages.length > 0 ||
    Boolean(currentUsage) ||
    activeAttachments.length > 0 ||
    Boolean(activeAttachment);

  if (hasLiveTurn) {
    const liveNumber = turns.length + 1;
    const liveId = 'live-turn';
    const liveTools = currentTools.map((t, idx) => normalizeTool(t, liveNumber, idx));
    const liveUsage = normalizeTurnUsage({
      rawUsage: currentUsage,
      runningInputChars: runningChars + (activePrompt || '').length + 1200,
      outputChars: (streamingContent || '').length,
      modelId: selectedModel,
      contextWindow: activeContextWindow,
      turnNumber: liveNumber,
      isLive: true
    });
    const sources = extractTurnSources({
      tools: liveTools,
      userPrompt: activePrompt,
      liveMemoriesUsed: currentMemoriesUsed,
      attachments: activeAttachments,
      attachment: activeAttachment,
      turnNumber: liveNumber,
      turnId: liveId,
      isLive: true
    });
    turns.push({
      id: liveId,
      turnNumber: liveNumber,
      prompt: activePrompt || 'Current prompt',
      createdAt: new Date().toISOString(),
      tools: liveTools,
      sources,
      usage: liveUsage,
      isLive: true
    });
  }

  let stagedSourceTurn: InspectorTurn | null = null;
  const stagedList = attachments.length > 0 ? attachments : imageAttachment ? [imageAttachment] : [];
  if (!hasLiveTurn && stagedList.length > 0) {
    const stagedNumber = turns.length + 1;
    const stagedId = 'staged-turn';
    const sources = extractTurnSources({
      attachments: stagedList.map((att) => ({
        name: att.name,
        size: att.size,
        isImage: att.isImage,
        staged: true
      })),
      turnNumber: stagedNumber,
      turnId: stagedId,
      isLive: true
    });
    stagedSourceTurn = {
      id: stagedId,
      turnNumber: stagedNumber,
      prompt:
        stagedList.length > 1
          ? `${stagedList.length} staged attachments in composer`
          : 'Staged attachment in composer',
      createdAt: new Date().toISOString(),
      tools: [],
      sources,
      usage: null,
      isLive: true,
      isStaged: true
    };
  }

  const activityCount = turns.reduce((sum, t) => sum + t.tools.length, 0);
  const sourcesCount =
    turns.reduce((sum, t) => sum + t.sources.length, 0) +
    (stagedSourceTurn ? stagedSourceTurn.sources.length : 0);
  const usageTurns = turns.filter((t) => Boolean(t.usage));
  const inputTokens = usageTurns.reduce((sum, t) => sum + (t.usage?.inputTokens || 0), 0);
  const outputTokens = usageTurns.reduce((sum, t) => sum + (t.usage?.outputTokens || 0), 0);
  const cachedTokens = usageTurns.reduce((sum, t) => sum + (t.usage?.cachedTokens || 0), 0);
  const totalTokens = usageTurns.reduce((sum, t) => sum + (t.usage?.totalTokens || 0), 0);
  const hasEstimated = usageTurns.some((t) => Boolean(t.usage?.estimated));
  const latestUsageTurn = usageTurns[usageTurns.length - 1] || null;
  const contextTokens = latestUsageTurn?.usage?.contextTokens || 0;
  const contextWindow = Number(
    activeContextWindow || latestUsageTurn?.usage?.contextWindow || 1048576
  );

  const sourceTurns = stagedSourceTurn ? [...turns, stagedSourceTurn] : turns;

  return {
    turns,
    sourceTurns,
    usageTurns,
    activityCount,
    sourcesCount,
    usageCount: usageTurns.length,
    usageSummary: {
      inputTokens,
      outputTokens,
      cachedTokens,
      totalTokens,
      contextTokens,
      contextWindow,
      hasEstimated,
      latestIsLive: Boolean(latestUsageTurn?.isLive)
    }
  };
};
