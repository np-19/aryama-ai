import {
  type NormalizedTool,
  type TurnSource,
  type AttachmentLike,
  type MemoryUsedLike,
  type MessageMetadataLike
} from './inspector';

const isHttpUrl = (url: unknown): url is string =>
  typeof url === 'string' && /^https?:\/\//i.test(url.trim());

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
    } else if ((tool.name === 'repo_grep' || tool.name === 'github_search_code') && typeof res === 'object' && !Array.isArray(res)) {
      const result = res as Record<string, unknown>;
      const verifiedSha = typeof result.commit === 'string' && result.commit.trim() ? result.commit.trim().slice(0, 7) : null;
      if (Array.isArray(result.matches)) {
        result.matches.forEach((hit, index) => {
          if (!hit || typeof hit !== 'object') return;
          if (hit.verified === false) return;
          if (typeof hit.path !== 'string' || typeof hit.line !== 'number' || !Number.isFinite(hit.line) || hit.line < 1) return;
          const url = isHttpUrl(hit.url) ? hit.url.trim() : undefined;
          sources.push({
            id: `${turnId}-gh-match-${tool.id || tIdx}-${index}`,
            kind: 'rag',
            badge: 'GITHUB',
            title: hit.path,
            subtitle: `${result.repo || 'GitHub'} · L${hit.line}`,
            url,
            content: typeof hit.text === 'string' ? hit.text : '',
            status: verifiedSha ? `Verified at ${verifiedSha}` : undefined,
            turnNumber,
            isLive
          });
        });
      }
    } else if ((tool.name === 'repo_read_file' || tool.name === 'github_read_file') && typeof res === 'object' && !Array.isArray(res)) {
      const resObj = res as Record<string, unknown>;
      if (!resObj.error && typeof resObj.path === 'string') {
        const range = typeof resObj.start_line === 'number'
          ? `L${resObj.start_line}${typeof resObj.end_line === 'number' && resObj.end_line !== resObj.start_line ? `–L${resObj.end_line}` : ''}`
          : '';
        const url = isHttpUrl(resObj.url) ? resObj.url.trim() : undefined;
        const rawCommit = typeof resObj.commit === 'string'
          ? resObj.commit
          : typeof resObj.commit_sha === 'string'
            ? resObj.commit_sha
            : '';
        const commitSha = rawCommit.trim() ? rawCommit.trim().slice(0, 7) : null;
        sources.push({
          id: `${turnId}-gh-file-${tool.id || tIdx}`,
          kind: 'rag',
          badge: 'GITHUB',
          title: resObj.path,
          subtitle: `${(resObj.repo as string) || 'GitHub'}${range ? ` · ${range}` : ''}`,
          url,
          content: typeof resObj.content === 'string' ? resObj.content : '',
          status: commitSha ? `Verified at ${commitSha}` : undefined,
          turnNumber,
          isLive
        });
      }
    } else if ((tool.name === 'repo_get_pr_or_issue' || tool.name === 'github_get_pr_or_issue') && typeof res === 'object' && !Array.isArray(res)) {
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
