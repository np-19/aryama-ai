import type { TurnUsage } from '../types/api';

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

export interface ExtractTurnSourcesInput {
  tools?: NormalizedTool[];
  userPrompt?: string;
  userMeta?: MessageMetadataLike;
  modelMeta?: MessageMetadataLike;
  liveMemoriesUsed?: MemoryUsedLike[];
  attachments?: AttachmentLike[];
  attachment?: AttachmentLike | null;
  turnNumber?: number;
  turnId?: string;
  isLive?: boolean;
}

export const extractTurnSources = ({
  tools = [],
  userPrompt = '',
  userMeta = {},
  modelMeta = {},
  liveMemoriesUsed = [],
  attachments = [],
  attachment = null,
  turnNumber = 1,
  turnId = 'turn-1',
  isLive = false
}: ExtractTurnSourcesInput): TurnSource[] => {
  const sources: TurnSource[] = [];
  const seenAttachmentNames = new Set<string>();

  const memoriesList = Array.isArray(modelMeta?.memories_used)
    ? modelMeta.memories_used
    : isLive && Array.isArray(liveMemoriesUsed)
      ? liveMemoriesUsed
      : [];

  memoriesList.forEach((mem, idx) => {
    if (!mem?.title) return;
    sources.push({
      id: `${turnId}-memory-${idx}`,
      kind: 'memory',
      badge: mem.badge || 'MEMORY',
      title: mem.title,
      subtitle: mem.subtitle || 'Durable user context',
      size: null,
      isImage: false,
      status: 'Injected into prompt',
      turnNumber,
      isLive
    });
  });

  const liveList =
    Array.isArray(attachments) && attachments.length > 0
      ? attachments
      : attachment?.name
        ? [attachment]
        : [];

  liveList.forEach((att, idx) => {
    if (!att?.name || seenAttachmentNames.has(att.name)) return;
    seenAttachmentNames.add(att.name);
    sources.push({
      id: `${turnId}-attach-live-${idx}`,
      kind: 'attachment',
      badge: 'ATTACH',
      title: att.name,
      subtitle: att.isImage ? 'Image attachment' : 'Document attachment',
      size: att.size ?? null,
      isImage: Boolean(att.isImage),
      status: att.staged ? 'Staged in prompt' : isLive ? 'Attached in live turn' : 'Attached in turn',
      turnNumber,
      isLive
    });
  });

  const metaAtts = Array.isArray(userMeta?.attachments)
    ? userMeta.attachments
    : userMeta?.attachment?.name
      ? [userMeta.attachment]
      : [];

  metaAtts.forEach((metaAtt, idx) => {
    const attName = metaAtt?.name || metaAtt?.filename;
    if (!attName || seenAttachmentNames.has(attName)) return;
    seenAttachmentNames.add(attName);
    sources.push({
      id: `${turnId}-attach-meta-${idx}`,
      kind: 'attachment',
      badge: 'ATTACH',
      title: attName,
      subtitle: metaAtt.isImage ? 'Image attachment' : 'Document attachment',
      size: metaAtt.size ?? null,
      isImage: Boolean(metaAtt.isImage),
      ocrUsed: Boolean(metaAtt.ocr_used),
      status: 'Included in chat history',
      turnNumber,
      isLive
    });
  });

  if (typeof userPrompt === 'string' && userPrompt.includes('<AttachedDocument')) {
    const regex = /<AttachedDocument name="([^"]+)">([\s\S]*?)<\/AttachedDocument>/g;
    let match: RegExpExecArray | null;
    let docIdx = 0;
    while ((match = regex.exec(userPrompt)) !== null) {
      const name = match[1];
      const extractedText = (match[2] || '').trim();
      if (!seenAttachmentNames.has(name)) {
        seenAttachmentNames.add(name);
        sources.push({
          id: `${turnId}-attach-doc-${docIdx}`,
          kind: 'attachment',
          badge: 'ATTACH',
          title: name,
          subtitle: 'Document attachment',
          content: extractedText,
          size: null,
          isImage: false,
          status: 'Included in chat history',
          turnNumber,
          isLive
        });
      } else {
        const existing = sources.find((s) => s.kind === 'attachment' && s.title === name);
        if (existing && !existing.content && extractedText) {
          existing.content = extractedText;
        }
      }
      docIdx += 1;
    }
  }

  tools.forEach((tool, tIdx) => {
    const res = tool?.result;
    if (!res) return;

    if (tool.name === 'search_knowledge_base' || tool.name === 'read_space_source') {
      const resObj = typeof res === 'object' && !Array.isArray(res) ? (res as Record<string, unknown>) : null;
      const items = Array.isArray(res)
        ? res
        : Array.isArray(resObj?.results)
          ? resObj.results
          : Array.isArray(resObj?.passages)
            ? resObj.passages
            : [];
      items.forEach((rawItem, idx) => {
        const item = rawItem as Record<string, unknown> | null;
        if (!item?.document && !item?.content) return;
        const srcKind = typeof item.source_kind === 'string' ? item.source_kind : 'file';
        const badge = srcKind.startsWith('github')
          ? 'GITHUB'
          : srcKind === 'url'
            ? 'URL'
            : srcKind === 'note'
              ? 'NOTE'
              : 'RAG';
        const lineRange = typeof item.start_line === 'number'
          ? `L${item.start_line}${typeof item.end_line === 'number' ? `–L${item.end_line}` : ''}`
          : null;
        const subtitle = lineRange
          ? `${typeof item.source_title === 'string' ? item.source_title : 'GitHub'} · ${lineRange}`
          : srcKind === 'url' && typeof item.url === 'string'
            ? item.url
            : srcKind === 'note'
              ? 'Space note'
              : item.page !== undefined && item.page !== null
                ? `Page ${item.page}`
                : 'Citation';
        sources.push({
          id: `${turnId}-rag-${tool.id || tIdx}-${idx}`,
          kind: 'rag',
          badge,
          title: (item.path as string) || (item.document as string) || 'Knowledge base document',
          subtitle,
          page: srcKind === 'file' ? ((item.page as number | string | null | undefined) ?? null) : null,
          url: typeof item.url === 'string' ? item.url : undefined,
          content: (item.content as string) || '',
          score: (item.score as number | null | undefined) ?? null,
          ocrUsed: Boolean(item.ocr_used),
          turnNumber,
          isLive
        });
      });
    } else if (tool.name === 'github_search_code' && typeof res === 'object' && !Array.isArray(res)) {
      const result = res as Record<string, unknown>;
      if (Array.isArray(result.matches)) {
        result.matches.forEach((hit, index) => {
          if (typeof hit?.path !== 'string' || typeof hit.line !== 'number') return;
          sources.push({
            id: `${turnId}-gh-match-${tool.id || tIdx}-${index}`,
            kind: 'rag',
            badge: 'GITHUB',
            title: hit.path,
            subtitle: `${result.repo || 'GitHub'} · L${hit.line}`,
            url: typeof hit.url === 'string' ? hit.url : undefined,
            content: typeof hit.text === 'string' ? hit.text : '',
            turnNumber,
            isLive
          });
        });
      }
    } else if (tool.name === 'github_read_file' && typeof res === 'object' && !Array.isArray(res)) {
      const resObj = res as Record<string, unknown>;
      if (!resObj.error && typeof resObj.path === 'string') {
        const range = typeof resObj.start_line === 'number'
          ? `L${resObj.start_line}${typeof resObj.end_line === 'number' ? `–L${resObj.end_line}` : ''}`
          : '';
        sources.push({
          id: `${turnId}-gh-file-${tool.id || tIdx}`,
          kind: 'rag',
          badge: 'GITHUB',
          title: resObj.path,
          subtitle: `${(resObj.repo as string) || 'GitHub'}${range ? ` · ${range}` : ''}`,
          url: typeof resObj.url === 'string' ? resObj.url : undefined,
          content: typeof resObj.content === 'string' ? resObj.content : '',
          turnNumber,
          isLive
        });
      }
    } else if (tool.name === 'github_get_pr_or_issue' && typeof res === 'object' && !Array.isArray(res)) {
      const resObj = res as Record<string, unknown>;
      if (!resObj.error && typeof resObj.number === 'number') {
        sources.push({
          id: `${turnId}-gh-issue-${tool.id || tIdx}`,
          kind: 'rag',
          badge: 'GITHUB',
          title: `${resObj.kind === 'pr' ? 'PR' : 'Issue'} #${resObj.number}: ${(resObj.title as string) || ''}`,
          subtitle: `${(resObj.repo as string) || 'GitHub'} · ${String(resObj.state || '')}`,
          url: typeof resObj.html_url === 'string' ? resObj.html_url : undefined,
          content: typeof resObj.body === 'string' ? resObj.body : '',
          turnNumber,
          isLive
        });
      }
    } else if (tool.name === 'search_web' && Array.isArray(res)) {
      res.forEach((rawItem, idx) => {
        const item = rawItem as Record<string, unknown> | null;
        if (!item?.url && !item?.title) return;
        let domain = '';
        try {
          if (typeof item.url === 'string' && item.url) {
            domain = new URL(item.url).hostname.replace(/^www\./, '');
          }
        } catch {
          domain = '';
        }
        sources.push({
          id: `${turnId}-web-${tool.id || tIdx}-${idx}`,
          kind: item.page_content ? 'article' : 'web',
          badge: item.page_content ? 'READ' : 'WEB',
          title: (item.title as string) || (item.url as string) || '',
          subtitle: domain || 'Web result',
          url: (item.url as string) || '',
          content:
            (item.page_content as string) ||
            (item.snippet as string) ||
            (item.body as string) ||
            '',
          engine: (item.engine as string) || tool.engine || null,
          turnNumber,
          isLive
        });
      });
    } else if (tool.name === 'fetch_web_page' && typeof res === 'object' && !Array.isArray(res)) {
      const resObj = res as Record<string, unknown>;
      const targetUrl = (resObj.url as string) || (tool.args?.url as string) || '';
      if (!targetUrl && !resObj.content) return;
      let domain = '';
      try {
        if (targetUrl) domain = new URL(targetUrl).hostname.replace(/^www\./, '');
      } catch {
        domain = '';
      }
      sources.push({
        id: `${turnId}-read-${tool.id || tIdx}`,
        kind: 'article',
        badge: 'READ',
        title: (resObj.title as string) || targetUrl || 'Fetched web page',
        subtitle: domain || 'Web page',
        url: targetUrl,
        content: (resObj.content as string) || (resObj.error as string) || '',
        engine: (resObj.engine as string) || tool.engine || null,
        turnNumber,
        isLive
      });
    }
  });

  return sources;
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
}: BuildInspectorTimelineInput): InspectorTimeline => {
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
