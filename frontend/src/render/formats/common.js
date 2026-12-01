// Shared helpers for the block parsers. Everything here is forgiving and never throws.

// Split one line into cells on `sep`, CSV-style: "double quotes" protect separators,
// and "" inside quotes is a literal quote. With `{parens: true}`, parentheses also
// protect separators (e.g. `Unstructured (text, images, blobs)`). Cells are trimmed.
export function cells(line, sep = ',', { parens = false } = {}) {
  const s = String(line ?? '');
  const out = [];
  let cur = '';
  let q = false;
  let depth = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '"') {
      if (q && s[i + 1] === '"') { cur += '"'; i++; continue; }
      q = !q;
      continue;
    }
    if (parens && !q) {
      if (c === '(') depth++;
      else if (c === ')' && depth > 0) depth--;
    }
    if (c === sep && !q && depth === 0) { out.push(cur.trim()); cur = ''; continue; }
    cur += c;
  }
  out.push(cur.trim());
  return out;
}

// Cells of a `|` row. Accepts markdown-table style edges: "| a | b |" → ['a', 'b'].
export function pipeCells(line) {
  let s = String(line ?? '').trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
  return cells(s, '|');
}

// A markdown table separator row such as "|---|:--:|" or "--- | ---".
export const isRuleRow = (line) => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(line);

// Drop a leading list marker that small models like to add: "- ", "* ", "• ", "1. ", "1) ".
export const stripBullet = (line) => String(line).replace(/^\s*(?:[-*•]|\d+[.)])\s+/, '');

export const HEADER = /^\s*([a-z][a-z _-]*?)\s*:\s*(.*)$/i;

// Split block lines into known `key: value` headers (allowed anywhere, case-insensitive)
// and the body (every other non-blank line, in order). Unknown keys stay in the body.
// `isBody(line, key, value)` lets a parser claim a line that looks like a header.
export function headers(lines, keys, isBody) {
  const h = {};
  const body = [];
  for (const raw of lines || []) {
    const line = raw == null ? '' : String(raw);
    const m = line.match(HEADER);
    const key = m && m[1].toLowerCase().replace(/[ -]/g, '_');
    if (m && keys.includes(key) && !(isBody && isBody(line, key, m[2]))) {
      h[key] = m[2].trim();
    } else if (line.trim()) {
      body.push(line);
    }
  }
  return { h, body };
}

// The block body as JSON, or null. Only tried when the text starts with { or [.
export function tryJSON(lines) {
  const s = (lines || []).join('\n').trim();
  if (!looksLikeJSON(lines)) return null;
  try {
    const v = JSON.parse(s);
    return v && typeof v === 'object' ? v : null;
  } catch {
    return null;
  }
}

// True when the first non-blank line starts a JSON value. Parsers use this to avoid
// reading half-streamed JSON as line-based rows.
export const looksLikeJSON = (lines) => {
  const first = (lines || []).find((l) => String(l).trim());
  return !!first && /^\s*[[{]/.test(first);
};

// Read a number written loosely: "1,940", "$12", "12%", "+3", "−4.5", "€ 1 200".
// Returns null when the text is not a number.
export function num(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (v == null) return null;
  const s = String(v).trim().replace(/[−–]/g, '-').replace(/[\s,_$€£¥₹%]/g, '').replace(/^\+/, '');
  if (!s || !/^-?(\d+\.?\d*|\.\d+)(e-?\d+)?$/i.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

export const truthy = (v) => /^(true|yes|y|1|on|checked)$/i.test(String(v ?? '').trim());

export const slug = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || 'field';

// Plain text or undefined; JSON values may be numbers or junk.
export const str = (v) => (v == null || typeof v === 'object' ? undefined : String(v).trim() || undefined);
