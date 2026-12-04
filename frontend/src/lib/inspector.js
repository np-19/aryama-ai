import { assetUrl } from './api';
import { splitFences } from '../render/parseFences';
import { hasBlockContent, parseBlock } from '../render/formats';
import { fenceSource } from '../render/fenceSource';

const ARTIFACT_BLOCK_KINDS = new Set(['chart', 'compare', 'diagram', 'mermaid', 'svg', 'app', 'ui']);

export const cleanTurnPrompt = (text) => {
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

const normalizeTool = (tool, turnNumber, idx) => ({
  id: tool.id || `turn-${turnNumber}-tool-${idx}`,
  name: tool.name || tool.tool || 'tool',
  engine:
    tool.engine ||
    (Array.isArray(tool.result) && tool.result[0]?.engine) ||
    tool.result?.engine ||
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
});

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
}) => {
  const sources = [];
  const seenAttachmentNames = new Set();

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

  const liveList = Array.isArray(attachments) && attachments.length > 0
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
      status: 'Included in chat history',
      turnNumber,
      isLive
    });
  });

  if (typeof userPrompt === 'string' && userPrompt.includes('<AttachedDocument')) {
    const regex = /<AttachedDocument name="([^"]+)">([\s\S]*?)<\/AttachedDocument>/g;
    let match;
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

    if (tool.name === 'search_knowledge_base') {
      const items = Array.isArray(res) ? res : Array.isArray(res.results) ? res.results : [];
      items.forEach((item, idx) => {
        if (!item?.document && !item?.content) return;
        sources.push({
          id: `${turnId}-rag-${tool.id || tIdx}-${idx}`,
          kind: 'rag',
          badge: 'RAG',
          title: item.document || 'Knowledge base document',
          subtitle: item.page !== undefined && item.page !== null ? `Page ${item.page}` : 'Citation',
          page: item.page ?? null,
          content: item.content || '',
          score: item.score ?? null,
          turnNumber,
          isLive
        });
      });
    } else if (tool.name === 'search_web' && Array.isArray(res)) {
      res.forEach((item, idx) => {
        if (!item?.url && !item?.title) return;
        let domain = '';
        try {
          if (item.url) domain = new URL(item.url).hostname.replace(/^www\./, '');
        } catch {
          domain = '';
        }
        sources.push({
          id: `${turnId}-web-${tool.id || tIdx}-${idx}`,
          kind: 'web',
          badge: 'WEB',
          title: item.title || item.url,
          subtitle: domain || 'Web result',
          url: item.url || '',
          content: item.snippet || item.body || '',
          engine: item.engine || tool.engine || null,
          turnNumber,
          isLive
        });
      });
    } else if (tool.name === 'fetch_web_page' && typeof res === 'object' && !Array.isArray(res)) {
      const targetUrl = res.url || tool.args?.url || '';
      if (!targetUrl && !res.content) return;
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
        title: res.title || targetUrl || 'Fetched web page',
        subtitle: domain || 'Web page',
        url: targetUrl,
        content: res.content || res.error || '',
        engine: res.engine || tool.engine || null,
        turnNumber,
        isLive
      });
    }
  });

  return sources;
};

export const extractTurnArtifacts = ({
  tools = [],
  images = [],
  modelContent = '',
  isInterrupted = false,
  turnNumber = 1,
  turnId = 'turn-1',
  isLive = false
}) => {
  const artifacts = [];

  images.forEach((imgUrl, idx) => {
    if (!imgUrl) return;
    artifacts.push({
      id: `${turnId}-img-${idx}`,
      kind: 'image',
      badge: 'PLOT',
      title: `Generated Figure ${String(idx + 1).padStart(2, '0')}`,
      subtitle: isLive ? 'Live turn' : `Turn ${String(turnNumber).padStart(2, '0')}`,
      url: assetUrl(imgUrl),
      rawUrl: imgUrl,
      status: 'completed',
      turnNumber,
      isLive
    });
  });

  if (typeof modelContent === 'string' && (modelContent.includes('```') || modelContent.includes('~~~'))) {
    let fenceIdx = -1;
    let richCount = 0;
    for (const seg of splitFences(modelContent, { allowTrailingCloser: !isLive && !isInterrupted })) {
      if (seg.t !== 'block') continue;
      fenceIdx += 1;
      if (!seg.closed || !ARTIFACT_BLOCK_KINDS.has(seg.lang)) continue;
      const parsed = parseBlock(seg, { partial: false });
      if (!hasBlockContent(parsed)) continue;
      if (seg.lang === 'diagram' && parsed.warnings.length) continue;
      richCount += 1;
      artifacts.push({
        id: `${turnId}-block-${fenceIdx}`,
        kind: 'rich_block',
        blockKind: seg.lang,
        badge: seg.lang.toUpperCase(),
        title:
          parsed.title ||
          parsed.label ||
          `${seg.lang.toUpperCase()} ${String(richCount).padStart(2, '0')}`,
        subtitle: isLive ? 'Live turn' : `Turn ${String(turnNumber).padStart(2, '0')}`,
        fenceContent: fenceSource(seg),
        source: seg.lines.join('\n'),
        status: 'completed',
        turnNumber,
        isLive
      });
    }
  }

  tools.forEach((tool, idx) => {
    if (tool.name !== 'execute_python_code') return;
    const hasResult = tool.result !== null && tool.result !== undefined;
    if (!hasResult && tool.status !== 'running') return;

    const res = tool.result;
    const output =
      res && typeof res === 'object'
        ? res.output || res.stdout || res.stderr || res.error || ''
        : res !== null && res !== undefined
          ? String(res)
          : '';
    const errorMsg = res && typeof res === 'object' ? res.error || '' : '';

    artifacts.push({
      id: `${turnId}-code-${tool.id || idx}`,
      kind: 'code_output',
      badge: 'CODE',
      title: `Python Output ${String(idx + 1).padStart(2, '0')}`,
      subtitle: 'execute_python_code',
      code: tool.args?.code || '',
      output,
      error: errorMsg,
      status: tool.status || (errorMsg ? 'failed' : 'completed'),
      duration_ms: tool.duration_ms ?? null,
      turnNumber,
      isLive
    });
  });

  return artifacts;
};

export const normalizeTurnUsage = ({
  rawUsage = null,
  runningInputChars = 0,
  outputChars = 0,
  modelId = null,
  contextWindow = 131072,
  turnNumber = 1,
  isLive = false
}) => {
  if (rawUsage && typeof rawUsage === 'object' && rawUsage.total_tokens !== undefined) {
    const inputTokens = Number(rawUsage.input_tokens || 0);
    const outputTokens = Number(rawUsage.output_tokens || 0);
    const cachedTokens = Number(rawUsage.cached_tokens || 0);
    const totalTokens = Number(rawUsage.total_tokens ?? inputTokens + outputTokens);
    const contextTokens = Number(rawUsage.context_tokens ?? inputTokens + outputTokens);
    return {
      inputTokens,
      outputTokens,
      cachedTokens,
      totalTokens,
      contextTokens,
      contextWindow: Number(rawUsage.context_window || contextWindow || 131072),
      llmCalls: Number(rawUsage.llm_calls || 1),
      estimated: Boolean(rawUsage.estimated),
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
    model: modelId || null,
    turnNumber,
    isLive
  };
};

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
}) => {
  const turns = [];
  let turnCount = 0;
  let runningChars = 0;

  for (let i = 0; i < messages.length; i += 1) {
    const msg = messages[i];
    if (msg.role === 'user') {
      turnCount += 1;
      const next = messages[i + 1];
      const modelMsg = next && next.role === 'model' ? next : null;
      const meta = modelMsg?.metadata || modelMsg?.meta || {};
      const userMeta = msg.metadata || msg.meta || {};
      const rawTools = Array.isArray(meta.tools) ? meta.tools : [];
      const rawImages = Array.isArray(meta.images) ? meta.images : [];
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

      const artifacts = extractTurnArtifacts({
        tools,
        images: rawImages,
        modelContent: modelText,
        isInterrupted: Boolean(modelMsg?.interrupted || meta.interrupted),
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
        artifacts,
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
    const artifacts = extractTurnArtifacts({
      tools: liveTools,
      images: currentImages,
      modelContent: streamingContent,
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
      artifacts,
      usage: liveUsage,
      isLive: true
    });
  }

  let stagedSourceTurn = null;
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
      prompt: stagedList.length > 1 ? `${stagedList.length} staged attachments in composer` : 'Staged attachment in composer',
      createdAt: new Date().toISOString(),
      tools: [],
      sources,
      artifacts: [],
      usage: null,
      isLive: true,
      isStaged: true
    };
  }

  const activityCount = turns.reduce((sum, t) => sum + t.tools.length, 0);
  const sourcesCount =
    turns.reduce((sum, t) => sum + t.sources.length, 0) +
    (stagedSourceTurn ? stagedSourceTurn.sources.length : 0);
  const artifactsCount = turns.reduce((sum, t) => sum + t.artifacts.length, 0);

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
    artifactsCount,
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
