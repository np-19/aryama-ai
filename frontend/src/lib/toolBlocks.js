// Pure helpers for the app-built blocks (steps, sources). They read the
// message's tool events (`message.tools`, see lib/messages.js normalizeTool and
// store addToolEnd); the model never writes these blocks.

import { isUtilityTool, toolLabel } from './constants';

const firstLine = (text) =>
  String(text || '')
    .split('\n')
    .map((line) => line.trim())
    .find(Boolean) || '';

const stripScheme = (url) => String(url || '').replace(/^https?:\/\//i, '').replace(/\/$/, '');

/** One short line describing what a tool call did, from its arguments. */
export const stepDetail = (tool) => {
  const args = tool?.args && typeof tool.args === 'object' ? tool.args : {};
  switch (tool?.name) {
    case 'fetch_web_page':
      return stripScheme(args.url);
    case 'execute_python_code':
      return firstLine(args.code);
    case 'remember_fact':
      return args.fact || '';
    case 'forget_fact':
      return ''; // only a memory id, nothing readable
    case 'compact_context':
      if (!args.messages) return '';
      return tool.status === 'running'
        ? `summarizing ${args.messages} older messages`
        : `${args.messages} older messages summarized`;
    default: {
      if (typeof args.query === 'string') return args.query;
      const firstString = Object.values(args).find((v) => typeof v === 'string' && v.trim());
      return firstString ? firstLine(firstString) : '';
    }
  }
};

/** Tools shown in the steps block (utility tools stay hidden, as before). */
export const visibleSteps = (tools = []) => tools.filter((tool) => !isUtilityTool(tool?.name));

const SINGLE_STEP_DONE = {
  search_web: 'Searched the web',
  fetch_web_page: 'Read web page',
  execute_python_code: 'Ran Python',
  search_knowledge_base: 'Searched files',
  remember_fact: 'Saved to memory',
  forget_fact: 'Updated memory',
  search_past_conversations: 'Searched past chats',
  compact_context: 'Compacted conversation'
};

const SINGLE_STEP_RUNNING = {
  search_web: 'Searching the web…',
  fetch_web_page: 'Reading web page…',
  execute_python_code: 'Running Python…',
  search_knowledge_base: 'Searching files…',
  remember_fact: 'Saving to memory…',
  forget_fact: 'Updating memory…',
  search_past_conversations: 'Searching past chats…',
  compact_context: 'Compacting conversation…'
};

export const formatStepDuration = (ms) => {
  if (ms === null || ms === undefined || !Number.isFinite(Number(ms))) return '';
  const totalSeconds = Number(ms) / 1000;
  if (totalSeconds >= 60) {
    const mins = Math.floor(totalSeconds / 60);
    const secs = Math.round(totalSeconds % 60);
    return `${mins}m ${secs}s`;
  }
  return `${totalSeconds.toFixed(1)}s`;
};

export const stepsDuration = (steps = []) => {
  const total = steps.reduce((sum, tool) => sum + (Number(tool.duration_ms) || 0), 0);
  return total > 0 ? formatStepDuration(total) : '';
};

export const stepsTitle = (steps, working) => {
  if (working) {
    const active = steps.find((tool) => tool?.status === 'running');
    return (active && SINGLE_STEP_RUNNING[active.name]) || 'Working…';
  }
  if (steps.length === 1) {
    const only = steps[0];
    return SINGLE_STEP_DONE[only?.name] || toolLabel(only?.name);
  }
  return `Used ${steps.length} tools`;
};

export const domainOf = (url) => {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
};

const isHttpUrl = (url) => typeof url === 'string' && /^https?:\/\//i.test(url.trim());

// Same page with or without a trailing slash, fragment or `www.` counts once.
const urlKey = (url) => {
  try {
    const u = new URL(url.trim());
    u.hash = '';
    return `${u.hostname.replace(/^www\./, '')}${u.pathname.replace(/\/$/, '')}${u.search}`.toLowerCase();
  } catch {
    return url.trim().toLowerCase();
  }
};

const clip = (text, max = 220) => {
  const flat = String(text || '')
    .replace(/[#*_`>[\]]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat;
};

/**
 * Pages for the sources block: unique by URL, pages actually read
 * (fetch_web_page) first and marked `read`, then search hits in the order the
 * tools ran. Failed reads, direct answers, "no results" messages and errors are
 * skipped. → [{url, title, domain, snippet, read}]
 */
export const collectSources = (tools = []) => {
  const read = [];
  const hits = [];
  for (const tool of tools) {
    if (!tool || tool.status === 'failed' || tool.status === 'running') continue;
    const result = tool.result;
    if (tool.name === 'fetch_web_page') {
      if (result && typeof result === 'object' && !result.error && isHttpUrl(result.url)) {
        read.push({ url: result.url.trim(), title: result.title, text: result.content });
      }
    } else if (tool.name === 'search_web' && Array.isArray(result)) {
      for (const item of result) {
        if (item && typeof item === 'object' && !item.error && isHttpUrl(item.url)) {
          hits.push({ url: item.url.trim(), title: item.title, text: item.snippet });
        }
      }
    }
  }

  const byKey = new Map();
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
