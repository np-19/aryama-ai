import { isValidElement, type ReactElement, type ReactNode } from 'react';
import type { ToolBlockItem } from '../../../lib/toolBlocks';

export const CITATION_REGEX = /\[Document:\s*([^,\]]+?)\s*,\s*Page:\s*(\d+)\s*\]/gi;

export interface KnowledgeBaseChunk {
  document?: string;
  page?: number | string | null;
  content?: string;
  score?: number | null;
  [key: string]: unknown;
}

export interface HastNodeLike {
  tagName?: string;
  children?: HastNodeLike[];
}

export function extractPlainText(node: ReactNode): string {
  if (node === null || node === undefined || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(extractPlainText).join('');
  if (isValidElement(node)) {
    const element = node as ReactElement<{ children?: ReactNode }>;
    return extractPlainText(element.props?.children);
  }
  return '';
}

export function linkifyCitations(text: string): string;
export function linkifyCitations<T>(text: T): T;
export function linkifyCitations(text: unknown): unknown {
  if (typeof text !== 'string' || !text.includes('[Document:')) return text;
  return text.replace(CITATION_REGEX, (_, docName: string, pageNum: string) => {
    const cleanDoc = docName.trim();
    const shortDoc = cleanDoc.length > 32 ? `${cleanDoc.slice(0, 29)}...` : cleanDoc;
    const params = new URLSearchParams({ doc: cleanDoc, page: pageNum });
    return `[${shortDoc} · p.${pageNum}](#cite:${params.toString()})`;
  });
}

export function findSourceChunk(
  tools: ToolBlockItem[] | null | undefined,
  docName: string | null | undefined,
  pageNum: string | number | null | undefined
): KnowledgeBaseChunk | null {
  if (!Array.isArray(tools)) return null;
  const targetDoc = (docName || '').toLowerCase();
  const targetPage = Number(pageNum);
  for (const tool of tools) {
    if (tool?.name !== 'search_knowledge_base' && tool?.name !== 'read_space_source') continue;
    const result = tool.result as
      | KnowledgeBaseChunk[]
      | { results?: KnowledgeBaseChunk[]; passages?: KnowledgeBaseChunk[] }
      | null
      | undefined;
    const items: KnowledgeBaseChunk[] = Array.isArray(result)
      ? result
      : result && typeof result === 'object' && Array.isArray(result.results)
        ? result.results
        : result && typeof result === 'object' && Array.isArray(result.passages)
          ? result.passages
          : [];
    const exact = items.find(
      (item) =>
        item?.document?.toLowerCase() === targetDoc &&
        Number(item?.page) === targetPage
    );
    if (exact) return exact;
    const byDoc = items.find((item) =>
      item?.document?.toLowerCase().includes(targetDoc)
    );
    if (byDoc) return byDoc;
  }
  return null;
}

export function containsImage(node: HastNodeLike | null | undefined): boolean {
  return Boolean(node?.tagName === 'img' || node?.children?.some(containsImage));
}
