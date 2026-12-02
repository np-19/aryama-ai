// Reply path for interactive blocks (choices, form). An answer is an ordinary
// user turn whose text is what the model reads, marked with
// replyTo = {message_id, block_index, kind}. Whether a block is answered is
// derived from history: a later user message whose replyTo points at it.
// block_index counts every fence in the reply (code fences included), in order.

export const INTERACTIVE_KINDS = ['choices', 'form', 'ui', 'app'];

const EMPTY = '—';

// messages (normalised) → Map(model message id → {[block_index]: reply text}).
export function collectBlockReplies(messages = []) {
  const byMessage = new Map();
  for (const m of messages) {
    const r = m?.role === 'user' ? m.replyTo : null;
    if (!r?.message_id || !Number.isInteger(r.block_index)) continue;
    const entry = byMessage.get(r.message_id) || {};
    // The first answer wins; a later one would have been sent from an older block.
    if (!(r.block_index in entry)) entry[r.block_index] = m.content || '';
    byMessage.set(r.message_id, entry);
  }
  return byMessage;
}

export function latestModelIndex(messages = []) {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i]?.role === 'model') return i;
  }
  return -1;
}

// 'open' (can answer), 'locked' (latest reply, but a turn is streaming), 'expired'.
export function blockMode({ isLatest, isStreaming }) {
  if (!isLatest) return 'expired';
  return isStreaming ? 'locked' : 'open';
}

const lines = (text) =>
  String(text || '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

/* ---------- choices ---------- */

// One label per line, so labels containing commas survive the round trip.
export const choicesReplyText = (labels) => labels.join('\n');

export function pickedLabels(reply, options = []) {
  const said = new Set(lines(reply));
  return options.map((o) => o.label).filter((label) => said.has(label.trim()));
}

/* ---------- form ---------- */

export function initialFormValues(fields = []) {
  const values = {};
  for (const f of fields) {
    if (f.type === 'checkbox') {
      values[f.name] = f.options?.length
        ? Array.isArray(f.default) ? f.default : []
        : f.default === true;
    } else {
      values[f.name] = f.default ?? '';
    }
  }
  return values;
}

const isEmpty = (field, value) => {
  if (field.type === 'checkbox') return field.options?.length ? !value?.length : value !== true;
  return !String(value ?? '').trim();
};

export const missingFields = (fields = [], values = {}) =>
  fields.filter((f) => f.required && isEmpty(f, values[f.name]));

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const URL_RE = /^https?:\/\/\S+/i;

export const formatInvalidFields = (fields = [], values = {}) =>
  fields.filter((f) => {
    const val = String(values[f.name] ?? '').trim();
    if (!val) return false;
    if (f.inputType === 'email') return !EMAIL_RE.test(val);
    if (f.inputType === 'url') return !URL_RE.test(val);
    return false;
  });

export function readDraft(storageKey) {
  if (!storageKey || typeof sessionStorage === 'undefined') return null;
  try {
    const raw = sessionStorage.getItem(storageKey);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function writeDraft(storageKey, draft) {
  if (!storageKey || typeof sessionStorage === 'undefined') return;
  try {
    if (draft === null) sessionStorage.removeItem(storageKey);
    else sessionStorage.setItem(storageKey, JSON.stringify(draft));
  } catch {
    /* ignore */
  }
}

function valueText(field, value) {
  if (field.type === 'checkbox') {
    if (!field.options?.length) return value === true ? 'yes' : 'no';
    return value?.length ? value.join(', ') : EMPTY;
  }
  const s = String(value ?? '').replace(/\r\n?/g, '\n').trim();
  return s ? s.replace(/\n/g, '\n  ') : EMPTY;
}

// `Form "<title>":` then one `Label: value` per line (multiline textareas use 2-space indent).
export function formReplyText(model, values) {
  const head = model.title ? `Form "${model.title}":` : 'Form:';
  const body = (model.fields || []).map((f) => `${f.label}: ${valueText(f, values[f.name])}`);
  return [head, ...body].join('\n');
}

function parseCheckboxOptions(text, options = []) {
  if (!text || !options.length) return [];
  let remaining = text.trim();
  const matched = new Set();
  const byLen = [...options].sort((a, b) => b.length - a.length);
  for (const opt of byLen) {
    const escaped = opt.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`(^|,\\s*)${escaped}(?=$|,\\s*)`);
    if (re.test(remaining)) {
      matched.add(opt);
      remaining = remaining.replace(re, (_, pre) => (pre ? ',' : '')).replace(/^,\s*|\s*,$/g, '');
    }
  }
  return options.filter((o) => matched.has(o));
}

// Reads a sent form back into field values, for the answered view after a reload.
export function parseFormReply(reply, fields = []) {
  const values = initialFormValues(fields);
  const byLongest = [...fields].sort((a, b) => b.label.length - a.label.length);
  const rawLines = String(reply || '').replace(/\r\n?/g, '\n').split('\n');
  const entries = [];
  for (const rawLine of rawLines.slice(1)) {
    if (!rawLine.trim()) continue;
    if (rawLine.startsWith('  ') && entries.length) {
      entries[entries.length - 1].raw += `\n${rawLine.slice(2)}`;
      continue;
    }
    const trimmed = rawLine.trim();
    const field = byLongest.find((f) => trimmed.startsWith(`${f.label}: `));
    if (!field) continue;
    entries.push({ field, raw: trimmed.slice(field.label.length + 2) });
  }
  for (const { field, raw } of entries) {
    const text = raw === EMPTY ? '' : raw;
    if (field.type === 'checkbox') {
      values[field.name] = field.options?.length
        ? parseCheckboxOptions(text, field.options)
        : text === 'yes';
    } else {
      values[field.name] = text;
    }
  }
  return values;
}
