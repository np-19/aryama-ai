// Pure helpers for the app-built blocks (steps, sources). They read the
// message's tool events (`message.tools`, see lib/messages.ts normalizeTool and
// store addToolEnd); the model never writes these blocks.

import { isUtilityTool, toolLabel } from './constants';

export interface ToolBlockItem {
  name?: string;
  args?: Record<string, unknown>;
  result?: unknown;
  status?: string;
  duration_ms?: number | null;
}

export function evidenceLabel(tool: Pick<ToolBlockItem, 'name' | 'result'>): string {
  if (tool.name !== 'fetch_web_page' && tool.name !== 'search_web') return '';
  const row = Array.isArray(tool.result) ? tool.result[0] : tool.result;
  if (!row || typeof row !== 'object') return '';
  if (row.error) return 'Unavailable';
  if (row.evidence === 'unrelated') return 'No matching sources';
  if (row.evidence === 'empty' || row.message === 'No results found for query.') return 'No results';
  if (row.evidence === 'fallback') return 'Alternate source';
  if (row.evidence === 'partial' || row.truncated || row.warning) return 'Partial evidence';
  return '';
}

export interface CollectedSource {
  url: string;
  title: string;
  domain: string;
  snippet: string;
  read: boolean;
}

const firstLine = (text: unknown): string =>
  String(text || '')
    .split('\n')
    .map((line) => line.trim())
    .find(Boolean) || '';

const stripScheme = (url: unknown): string =>
  String(url || '')
    .replace(/^https?:\/\//i, '')
    .replace(/\/$/, '');

/** One short line describing what a tool call did, from its arguments. */
export const stepDetail = (tool: ToolBlockItem | null | undefined): string => {
  const args = tool?.args && typeof tool.args === 'object' ? tool.args : {};
  switch (tool?.name) {
    case 'fetch_web_page':
      return stripScheme(args.url);
    case 'read_space_source': {
      if (args.mode === 'list') return 'List chat and Space files';
      if (args.mode === 'visual') return args.page_start ? 'Inspect page ' + args.page_start : 'Inspect image';
      const doc = typeof args.document_name === 'string' ? args.document_name : '';
      const pStart = typeof args.page_start === 'number' ? args.page_start : null;
      const pEnd = typeof args.page_end === 'number' ? args.page_end : null;
      const range = pStart !== null ? (pEnd && pEnd !== pStart ? `p. ${pStart}–${pEnd}` : `p. ${pStart}`) : '';
      return [doc, range].filter(Boolean).join(' · ');
    }
    case 'repo_grep': {
      const q = typeof args.query === 'string' ? args.query : '';
      const g = typeof args.glob === 'string' && args.glob ? args.glob : '';
      return [q, g].filter(Boolean).join(' · ');
    }
    case 'github_search_code':
      return typeof args.query === 'string' ? args.query : '';
    case 'repo_read_file':
    case 'github_read_file':
      return typeof args.path === 'string' ? args.path : '';
    case 'repo_list_files':
      return (typeof args.glob === 'string' && args.glob) || (typeof args.path === 'string' && args.path) || (typeof args.repo === 'string' ? args.repo : '');
    case 'github_list_tree':
      return typeof args.path === 'string' && args.path ? args.path : typeof args.repo === 'string' ? args.repo : '';
    case 'repo_list_commits':
      if (typeof args.sha === 'string' && args.sha) return args.sha.slice(0, 7);
      if (typeof args.compare_base === 'string' && args.compare_base) {
        return `${args.compare_base}...${typeof args.compare_head === 'string' && args.compare_head ? args.compare_head : 'HEAD'}`;
      }
      return typeof args.path === 'string' && args.path ? args.path : typeof args.repo === 'string' ? args.repo : '';
    case 'github_list_commits':
      return typeof args.path === 'string' && args.path ? args.path : typeof args.repo === 'string' ? args.repo : '';
    case 'repo_get_pr_or_issue':
    case 'github_get_pr_or_issue':
      return typeof args.number === 'number' ? `#${args.number}` : typeof args.repo === 'string' ? args.repo : '';
    case 'execute_python_code': {
      if (args.discover) return 'Inspect SDK · ' + args.discover;
      const codeLine = firstLine(args.code);
      if (codeLine) return codeLine;
      const res =
        tool?.result && typeof tool.result === 'object' && !Array.isArray(tool.result)
          ? (tool.result as Record<string, unknown>)
          : null;
      if (res && ('operations' in res || 'usage' in res)) return 'Discover workspace';
      if (res && typeof res.error === 'string' && res.error.trim()) return firstLine(res.error);
      if (res && ('exit_code' in res || 'outputs' in res || 'images' in res)) return '';
      return tool?.status === 'failed' ? '' : 'Discover workspace';
    }
    case 'remember_fact':
      return typeof args.fact === 'string' ? args.fact : '';
    case 'update_space_progress': {
      if (typeof args.topic === 'string' && args.topic.trim()) {
        return typeof args.level === 'string' && args.level.trim()
          ? `${args.topic.trim()} · ${args.level.trim()}`
          : args.topic.trim();
      }
      const items = Array.isArray(args.items) ? args.items : [];
      const topics = items
        .map((item) => (item && typeof item === 'object' && typeof (item as { topic?: unknown }).topic === 'string'
          ? (item as { topic: string }).topic.trim()
          : ''))
        .filter(Boolean);
      if (topics.length === 0) return '';
      return topics.length <= 3 ? topics.join(', ') : `${topics.slice(0, 3).join(', ')} +${topics.length - 3}`;
    }
    case 'forget_fact':
      return ''; // only a memory id, nothing readable
    case 'compact_context':
      if (!args.messages) return '';
      return tool.status === 'running'
        ? `summarizing ${args.messages} older messages`
        : `${args.messages} older messages summarized`;
    default: {
      if (typeof args.query === 'string') return args.query;
      const firstString = Object.values(args).find(
        (v): v is string => typeof v === 'string' && Boolean(v.trim())
      );
      return firstString ? firstLine(firstString) : '';
    }
  }
};

/** Tools shown in the steps block (utility tools stay hidden, as before). */
export const visibleSteps = <T extends ToolBlockItem>(tools: T[] = []): T[] =>
  tools.filter((tool) => !isUtilityTool(tool?.name || ''));

const SINGLE_STEP_DONE: Record<string, string> = {
  search_web: 'Searched the web',
  discover_apps: 'Checked connected apps',
  list_my_repositories: 'Listed repositories',
  read_my_repository: 'Read repository',
  fetch_web_page: 'Read web page',
  execute_python_code: 'Ran Python',
  search_knowledge_base: 'Searched sources',
  read_space_source: 'Read source',
  repo_grep: 'Searched repository',
  repo_list_files: 'Listed repository files',
  repo_read_file: 'Read repository file',
  repo_list_commits: 'Checked commits',
  repo_get_pr_or_issue: 'Checked GitHub issues/PRs',
  github_search_code: 'Searched repository',
  github_list_tree: 'Browsed repository',
  github_read_file: 'Read GitHub file',
  github_list_commits: 'Checked commits',
  github_get_pr_or_issue: 'Checked GitHub issues/PRs',
  remember_fact: 'Saved to memory',
  forget_fact: 'Updated memory',
  update_space_progress: 'Updated progress',
  get_space_progress: 'Checked progress',
  search_past_conversations: 'Searched past chats',
  compact_context: 'Compacted conversation'
};

const SINGLE_STEP_RUNNING: Record<string, string> = {
  search_web: 'Searching the web…',
  fetch_web_page: 'Reading web page…',
  execute_python_code: 'Running Python…',
  search_knowledge_base: 'Searching sources…',
  read_space_source: 'Reading source…',
  repo_grep: 'Searching repository…',
  repo_list_files: 'Listing repository files…',
  repo_read_file: 'Reading repository file…',
  repo_list_commits: 'Checking commits…',
  repo_get_pr_or_issue: 'Checking GitHub issues/PRs…',
  github_search_code: 'Searching repository…',
  github_list_tree: 'Browsing repository…',
  github_read_file: 'Reading GitHub file…',
  github_list_commits: 'Checking commits…',
  github_get_pr_or_issue: 'Checking GitHub issues/PRs…',
  remember_fact: 'Saving to memory…',
  forget_fact: 'Updating memory…',
  update_space_progress: 'Updating progress…',
  get_space_progress: 'Checking progress…',
  search_past_conversations: 'Searching past chats…',
  compact_context: 'Compacting conversation…'
};

export const formatStepDuration = (ms: number | null | undefined): string => {
  if (ms === null || ms === undefined || !Number.isFinite(Number(ms))) return '';
  const totalSeconds = Number(ms) / 1000;
  if (totalSeconds >= 60) {
    const mins = Math.floor(totalSeconds / 60);
    const secs = Math.round(totalSeconds % 60);
    return `${mins}m ${secs}s`;
  }
  return `${totalSeconds.toFixed(1)}s`;
};

export const stepsDuration = (steps: ToolBlockItem[] = []): string => {
  const total = steps.reduce((sum, tool) => sum + (Number(tool.duration_ms) || 0), 0);
  return total > 0 ? formatStepDuration(total) : '';
};

export const stepsTitle = (steps: ToolBlockItem[], working: boolean): string => {
  if (working) {
    const active = steps.find((tool) => tool?.status === 'running');
    return (active?.name && SINGLE_STEP_RUNNING[active.name]) || 'Working…';
  }
  if (steps.length === 1) {
    const only = steps[0];
    const name = only?.name || '';
    return SINGLE_STEP_DONE[name] || toolLabel(name);
  }
  return `Used ${steps.length} tools`;
};

export const domainOf = (url: string): string => {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
};

const isHttpUrl = (url: unknown): url is string =>
  typeof url === 'string' && /^https?:\/\//i.test(url.trim());

// Same page with or without a trailing slash, fragment or `www.` counts once.
const urlKey = (url: string): string => {
  try {
    const u = new URL(url.trim());
    u.hash = '';
    return `${u.hostname.replace(/^www\./, '')}${u.pathname.replace(/\/$/, '')}${u.search}`.toLowerCase();
  } catch {
    return url.trim().toLowerCase();
  }
};

const clip = (text: unknown, max = 220): string => {
  const flat = String(text || '')
    .replace(/[#*_`>[\]]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat;
};

interface RawSourcePage {
  url: string;
  title?: string;
  text?: string;
}

interface TrackedSourcePage extends RawSourcePage {
  read: boolean;
  snippet?: string;
}

/**
 * Pages for the sources block: unique by URL, pages with extracted text
 * first and marked `read`, then search hits in the order the
 * tools ran. Failed reads, direct answers, "no results" messages and errors are
 * skipped. → [{url, title, domain, snippet, read}]
 */
export const collectSources = (tools: ToolBlockItem[] = []): CollectedSource[] => {
  const read: RawSourcePage[] = [];
  const hits: RawSourcePage[] = [];
  for (const tool of tools) {
    if (!tool || tool.status === 'failed' || tool.status === 'running') continue;
    const result = tool.result;
    if (tool.name === 'fetch_web_page') {
      if (result && typeof result === 'object' && !Array.isArray(result)) {
        const resObj = result as Record<string, unknown>;
        if (!resObj.error && isHttpUrl(resObj.url)) {
          read.push({
            url: resObj.url.trim(),
            title: typeof resObj.title === 'string' ? resObj.title : undefined,
            text: typeof resObj.content === 'string' ? resObj.content : undefined
          });
        }
      }
    } else if (tool.name === 'search_web' && Array.isArray(result)) {
      for (const item of result) {
        if (item && typeof item === 'object') {
          const itemObj = item as Record<string, unknown>;
          if (!itemObj.error && isHttpUrl(itemObj.url)) {
            const url = itemObj.url.trim();
            const title = typeof itemObj.title === 'string' ? itemObj.title : undefined;
            if (typeof itemObj.page_content === 'string' && itemObj.page_content) {
              read.push({ url, title, text: itemObj.page_content });
            }
            hits.push({
              url,
              title,
              text: typeof itemObj.snippet === 'string' ? itemObj.snippet : undefined
            });
          }
        }
      }
    }
  }

  const byKey = new Map<string, TrackedSourcePage>();
  for (const page of read) {
    const key = urlKey(page.url);
    if (!byKey.has(key)) byKey.set(key, { ...page, read: true });
  }
  for (const page of hits) {
    const key = urlKey(page.url);
    const seen = byKey.get(key);
    if (!seen) byKey.set(key, { ...page, read: false });
    else {
      // A read page keeps the search result's title/snippet when they're better.
      if (!seen.title && page.title) seen.title = page.title;
      if (seen.read && page.text) seen.snippet = seen.snippet || page.text;
    }
  }

  return [...byKey.values()].map((page) => {
    const domain = domainOf(page.url);
    return {
      url: page.url,
      title: clip(page.title, 160) || domain || page.url,
      domain,
      // The search snippet is a better one-liner than the start of a page's text.
      snippet: clip(page.snippet || page.text),
      read: page.read
    };
  });
};
