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

function valueText(field, value) {
  if (field.type === 'checkbox') {
    if (!field.options?.length) return value === true ? 'yes' : 'no';
    return value?.length ? value.join(', ') : EMPTY;
  }
  const s = String(value ?? '').replace(/\s*\n\s*/g, ' ').trim();
  return s || EMPTY;
}

// `Form "<title>":` then one `Label: value` per line (textarea newlines folded).
export function formReplyText(model, values) {
  const head = model.title ? `Form "${model.title}":` : 'Form:';
  const body = (model.fields || []).map((f) => `${f.label}: ${valueText(f, values[f.name])}`);
  return [head, ...body].join('\n');
}

// Reads a sent form back into field values, for the answered view after a reload.
export function parseFormReply(reply, fields = []) {
  const values = initialFormValues(fields);
  const byLabel = new Map(fields.map((f) => [f.label, f]));
  for (const line of lines(reply).slice(1)) {
    const i = line.indexOf(': ');
    const field = i > 0 ? byLabel.get(line.slice(0, i)) : null;
    if (!field) continue;
    const raw = line.slice(i + 2);
    const text = raw === EMPTY ? '' : raw;
    if (field.type === 'checkbox') {
      values[field.name] = field.options?.length
        ? field.options.filter((o) => `, ${text}, `.includes(`, ${o}, `))
        : text === 'yes';
    } else {
      values[field.name] = text;
    }
  }
  return values;
}
