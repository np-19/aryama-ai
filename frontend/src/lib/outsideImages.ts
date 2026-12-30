import { createContext } from 'react';
import { assetUrl } from './api';

// An image address is a message to its server: text hidden in a web page or a file can
// make the model write private parts of the chat into one. So a reply's images load by
// themselves only from this app, or when the exact address came from a web result (then
// the model added nothing to it). Any other waits for a click.

const WEB_TOOLS = new Set(['search_web', 'fetch_web_page']);

const strings = (value: unknown, out: string[], depth = 0): string[] => {
  if (typeof value === 'string') out.push(value);
  else if (value && typeof value === 'object' && depth < 8) {
    Object.values(value).forEach((v) => strings(v, out, depth + 1));
  }
  return out;
};

const ENDS = /[\s"'<>()[\]]/;

/** True when the text holds this address whole, not as the start of a longer one. */
function holds(text: string, url: string): boolean {
  for (let i = text.indexOf(url); i >= 0; i = text.indexOf(url, i + 1)) {
    const next = text[i + url.length];
    if (next === undefined || ENDS.test(next)) return true;
  }
  return false;
}

export interface ReplyToolLike {
  name?: string;
  result?: unknown;
}

/** The tools of the reply being drawn. */
export const ReplyToolsContext = createContext<ReplyToolLike[] | null>(null);

const originOf = (url: string): string | null => {
  try {
    return new URL(url, window.location.href).origin;
  } catch {
    return null;
  }
};

export function loadsByItself(
  src: string | null | undefined,
  tools?: ReplyToolLike[] | null
): boolean {
  const url = assetUrl(String(src || '').trim());
  if (/^(data:image\/|blob:)/i.test(url)) return true;
  const origin = originOf(url);
  if (origin && (origin === window.location.origin || origin === originOf(assetUrl('/')))) return true;
  return (tools || []).some(
    (t) => WEB_TOOLS.has(t?.name || '') && strings(t.result, []).some((text) => holds(text, url))
  );
}
