import { normalizeTurnUsage } from './inspector';

export const createId = () =>
  typeof crypto !== 'undefined' && crypto.randomUUID
    ? crypto.randomUUID()
    : `turn-${Date.now()}-${Math.random().toString(16).slice(2)}`;

export const normalizeTool = (tool, index) => ({
  id: tool?.id || `history-tool-${index}`,
  name: tool?.tool || tool?.name || 'tool',
  engine:
    tool?.engine ||
    (Array.isArray(tool?.result) && tool?.result[0]?.engine) ||
    tool?.result?.engine ||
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
});

// meta.reply_to marks a user turn that answers a choices/form block.
const replyToFrom = (meta) => {
  const r = meta?.reply_to;
  return r && typeof r === 'object' && r.message_id && Number.isInteger(r.block_index)
    ? { message_id: String(r.message_id), block_index: r.block_index, kind: r.kind }
    : null;
};

export const normalizeHistory = (messages = []) => {
  const result = [];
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
        role: 'user',
        content: userText,
        rawContent: current.content || userText,
        attachments: rawAtts,
        replyTo: replyToFrom(userMeta),
        tools: [],
        images: [],
        createdAt: current.created_at || current.createdAt || null
      });

      const next = messages[i + 1];
      if (next && (next.role === 'model' || next.role === 'assistant')) {
        const nextMeta = next.metadata || next.meta || {};
        const modelText = next.content || '';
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
          role: 'model',
          content: modelText,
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
        role: 'model',
        content: current.content || '',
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
