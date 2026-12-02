import { cells, looksLikeJSON, pipeCells, slug, str, tryJSON, truthy } from './common';
import { parseChart } from './chart';
import { parseField } from './form';

// ```ui — a layout built from small elements, one per line. Indenting a line by
// 2 spaces (or a tab) more than the line above puts it inside that element.
//
//   label: Itinerary            headers, top level only: label (shown as the kind
//   title: Kyoto, 3 days        label in the block header) and title
//   grid 3
//     metric Budget | 1200 USD | flights excluded
//   button Make it cheaper -> reply: Cut the budget to 800 USD
//
// Element lines are `name arg | arg | arg`, optionally ending in `-> reply: text`
// (button, item) or `-> url: https://…` (link). Inside `table`, `kv` and `chart`
// every line is a raw row. A line whose first word is not an element is read as
// `Key: value` (a key-value pair) when it has a colon, else as `- item` or text,
// so nothing the model writes is lost.
//
// → {title, label, nodes:[node], fields:[form field], interactive, warnings}
//   node = {type, args:[string], reply?, url?, children:[node], ...type extras}
//   extras: table {columns, rows}, kv {pairs:[[k, v]]}, chart {chart}, input {field}

// Elements that hold other elements.
export const UI_CONTAINERS = ['row', 'col', 'grid', 'section', 'tabs', 'tab', 'details', 'list', 'item'];
// Elements whose indented lines are rows, not elements.
const RAW = ['table', 'kv', 'chart'];
export const UI_ELEMENTS = [
  ...UI_CONTAINERS,
  ...RAW,
  'heading', 'text', 'metric', 'tag', 'progress', 'callout', 'image', 'divider',
  'button', 'link', 'input', 'submit', 'pair',
];

// Names small models reach for, mapped to the elements above.
const ALIASES = {
  column: 'col', stack: 'col', vstack: 'col', hstack: 'row', columns: 'grid',
  group: 'section', card: 'section', panel: 'section', box: 'section',
  tabset: 'tabs', collapse: 'details', more: 'details', toggle: 'details', accordion: 'details',
  ul: 'list', ol: 'list', li: 'item', step: 'item', task: 'item', todo: 'item',
  title: 'heading', h: 'heading', h1: 'heading', h2: 'heading', h3: 'heading', h4: 'heading', subheading: 'heading',
  p: 'text', para: 'text', paragraph: 'text', label: 'text', caption: 'text',
  stat: 'metric', kpi: 'metric', figure: 'metric',
  badge: 'tag', chip: 'tag', pill: 'tag', status: 'tag',
  bar: 'progress', meter: 'progress',
  note: 'callout', alert: 'callout', tip: 'callout', warning: 'callout', info: 'callout',
  img: 'image', picture: 'image', photo: 'image',
  hr: 'divider', separator: 'divider', rule: 'divider',
  btn: 'button', action: 'button', a: 'link', url: 'link',
  field: 'input', send: 'submit',
  keyvalue: 'kv', props: 'kv', properties: 'kv', details_list: 'kv', dl: 'kv',
  grid_table: 'table',
};
// The alias keeps its meaning as a tone: `warning Book early` is a warn callout.
const ALIAS_TONE = { warning: 'warn', info: 'info', tip: 'ok' };

const MAX_NODES = 600;
const MAX_DEPTH = 10;

const SUFFIX = /\s*(?:->|→|=>)\s*(reply|send|say|url|link|open|href)\s*:\s*(.*)$/i;
const NAME = /^([a-z][a-z0-9_]*)(?::(?=\s|$))?(?:\s+([\s\S]*))?$/i;
const BULLET = /^(?:[-*•]|\d+[.)])\s+/;

export const isHttpsUrl = (u) => /^https:\/\/[^\s/$.?#][^\s]*$/i.test(String(u || '').trim());

const indentOf = (line) => {
  const m = String(line).match(/^[ \t]*/)[0];
  return m.replace(/\t/g, '  ').length;
};

const resolveName = (word) => {
  const w = word.toLowerCase();
  if (UI_ELEMENTS.includes(w) && w !== 'pair') return w;
  return ALIASES[w] || null;
};

// One element line (trimmed, no indent) → node, or null for a blank line.
function readLine(text, parentType) {
  let s = text.trim();
  if (!s) return null;
  const node = { type: 'text', args: [], children: [] };

  const sm = s.match(SUFFIX);
  if (sm) {
    const kind = sm[1].toLowerCase();
    const value = sm[2].trim().replace(/^"(.*)"$/, '$1');
    s = s.slice(0, sm.index).trim();
    if (['url', 'link', 'open', 'href'].includes(kind)) node.url = value;
    else node.reply = value;
  }

  if (parentType === 'list' && BULLET.test(s)) {
    node.type = 'item';
    node.args = pipeCells(s.replace(BULLET, ''));
    return node;
  }
  if (/^-{3,}$|^\*{3,}$|^_{3,}$/.test(s)) {
    node.type = 'divider';
    return node;
  }
  if (BULLET.test(s)) {
    node.type = 'item';
    node.args = pipeCells(s.replace(BULLET, ''));
    return node;
  }

  const m = s.match(NAME);
  const name = m ? resolveName(m[1]) : null;
  if (name) {
    node.type = name;
    const rest = (m[2] || '').trim();
    if (name === 'input') {
      node.raw = rest;
    } else if (name === 'text' || name === 'heading' || name === 'callout') {
      // Prose keeps its pipes unless a tone follows the last one.
      const parts = pipeCells(rest);
      node.args = parts.length > 1 && /^(info|ok|warn|warning|done|tip)$/i.test(parts.at(-1))
        ? [parts.slice(0, -1).join(' | '), parts.at(-1)]
        : [rest];
      if (ALIAS_TONE[m[1].toLowerCase()] && node.args.length === 1) node.args.push(ALIAS_TONE[m[1].toLowerCase()]);
    } else {
      node.args = rest ? pipeCells(rest) : [];
    }
    return node;
  }

  // In a list every other line is an item.
  if (parentType === 'list') {
    node.type = 'item';
    node.args = pipeCells(s);
    return node;
  }
  // Not an element: `Key: value` is a pair, anything else is text.
  const ci = s.indexOf(':');
  if (ci > 0 && ci < 60 && !/^https?$/i.test(s.slice(0, ci))) {
    node.type = 'pair';
    node.args = [s.slice(0, ci).replace(/\*\*/g, '').trim(), s.slice(ci + 1).trim()];
    return node;
  }
  node.args = [s];
  return node;
}

function finishRaw(node, warnings) {
  const rows = (node.rows || []).map((r) => r.replace(BULLET, '').trim()).filter(Boolean);
  if (node.type === 'table') {
    const body = rows.filter((r) => !/^\|?\s*:?-{2,}/.test(r)).map((r) => (r.includes('|') ? pipeCells(r) : cells(r)));
    node.columns = body[0] || [];
    node.rows = body.slice(1);
    if (!node.columns.length) warnings.push('table with no rows');
  } else if (node.type === 'kv') {
    node.pairs = rows.map((r) => {
      const ci = r.indexOf(':');
      if (r.includes('|') && (ci < 0 || r.indexOf('|') < ci)) {
        const [k, ...v] = pipeCells(r);
        return [k, v.join(' | ')];
      }
      return ci > 0 ? [r.slice(0, ci).replace(/\*\*/g, '').trim(), r.slice(ci + 1).trim()] : [r, ''];
    });
    delete node.rows;
  } else if (node.type === 'chart') {
    const [type = '', title, unit] = node.args;
    const head = [title && `title: ${title}`, unit && `unit: ${unit}`].filter(Boolean);
    node.chart = { kind: 'chart', ...parseChart([...head, ...rows], type) };
    for (const w of node.chart.warnings || []) warnings.push(`chart: ${w}`);
    delete node.rows;
  }
}

// Walks the finished tree: checks args, names inputs, collects form fields.
function finish(nodes, ctx) {
  for (const node of nodes) {
    if (RAW.includes(node.type)) finishRaw(node, ctx.warnings);
    if (node.type === 'grid') {
      const n = parseInt(node.args[0], 10);
      node.cols = Number.isFinite(n) ? Math.min(6, Math.max(1, n)) : Math.min(4, Math.max(1, node.children.length)) || 2;
    }
    if (node.type === 'image' && !isHttpsUrl(node.args[0])) {
      ctx.warnings.push(`image "${node.args[0] || ''}" is not an https URL`);
      node.type = 'text';
      node.args = [node.args[1] || node.args[0] || ''];
    }
    if (node.type === 'link' || (node.type === 'button' && node.url)) {
      const url = node.url || node.args[1];
      if (isHttpsUrl(url)) {
        node.type = 'link';
        node.url = url.trim();
      } else {
        ctx.warnings.push(`link "${node.args[0] || ''}" has no https URL`);
        node.type = node.type === 'button' ? 'button' : 'text';
        delete node.url;
      }
    }
    if (node.type === 'button') {
      node.reply = node.reply || node.args[0];
      if (node.reply) ctx.interactive = true;
    }
    if (node.type === 'item' && node.reply) ctx.interactive = true;
    if (node.type === 'submit') ctx.interactive = true;
    if (node.type === 'input') {
      const f = parseField(node.raw || '');
      if (!f || !f.label) {
        ctx.warnings.push(`skipped input "${node.raw}": expected Label: type`);
        node.type = 'text';
        node.args = [node.raw || ''];
      } else {
        let { type } = f;
        if ((type === 'select' || type === 'radio') && !f.options.length) type = 'text';
        let def = f.def;
        if (type === 'checkbox') def = f.options.length ? cells(f.def, ',', { parens: true }).filter(Boolean) : truthy(f.def);
        else if (f.options.length && def && !f.options.includes(def)) def = '';
        let name = slug(f.label);
        for (let n = 2; ctx.names.has(name); n++) name = `${slug(f.label)}_${n}`;
        ctx.names.add(name);
        node.field = {
          label: f.label, name, type, options: f.options, default: def, required: f.required,
          ...(f.placeholder ? { placeholder: f.placeholder } : {}),
        };
        ctx.fields.push(node.field);
        ctx.interactive = true;
      }
      delete node.raw;
    }
    if (node.children.length) finish(node.children, ctx);
  }
}

// JSON fallback: {title, label, children:[{type, text|label, value, note, reply, url, children, rows}]}.
function fromJSON(j, warnings) {
  const toNode = (v) => {
    if (typeof v === 'string') return readLine(v, null);
    if (!v || typeof v !== 'object') return null;
    const type = resolveName(String(v.type || v.component || v.kind || 'text')) || 'text';
    const args = [v.text ?? v.label ?? v.title ?? v.name ?? v.src ?? v.url, v.value ?? v.detail ?? v.caption ?? v.href, v.note ?? v.description ?? v.tone ?? v.status]
      .map(str);
    while (args.length && args.at(-1) === undefined) args.pop();
    const node = { type, args: args.map((a) => a ?? ''), children: [] };
    if (type === 'grid' && v.columns) node.args = [String(v.columns)];
    if (str(v.reply)) node.reply = str(v.reply);
    if (str(v.url) && type !== 'image') node.url = str(v.url);
    if (type === 'input') node.raw = str(v.field) || `${str(v.label) || 'Answer'}: ${str(v.input_type) || 'text'}`;
    if (RAW.includes(type)) {
      node.rows = (Array.isArray(v.rows) ? v.rows : []).map((r) => (Array.isArray(r) ? r.join(' | ') : String(r)));
    }
    node.children = (Array.isArray(v.children) ? v.children : []).map(toNode).filter(Boolean);
    return node;
  };
  if (Array.isArray(j)) return { nodes: j.map(toNode).filter(Boolean) };
  if (!Array.isArray(j.children)) warnings.push('JSON ui needs a children array');
  return {
    title: str(j.title),
    label: str(j.label),
    nodes: (Array.isArray(j.children) ? j.children : []).map(toNode).filter(Boolean),
  };
}

export function parseUi(lines) {
  const warnings = [];
  let title;
  let label;
  let nodes = [];

  if (looksLikeJSON(lines)) {
    const j = tryJSON(lines);
    if (j) ({ title, label, nodes } = fromJSON(j, warnings));
  } else {
    const root = { type: 'root', children: [] };
    const stack = [{ indent: -1, node: root, depth: 0 }];
    let count = 0;
    for (const raw of lines || []) {
      const line = String(raw ?? '').replace(/\r$/, '');
      if (!line.trim()) continue;
      const indent = indentOf(line);
      const trimmed = line.trim();

      if (indent === 0) {
        const hm = trimmed.match(/^(title|label)\s*:\s*(.*)$/i);
        if (hm) {
          if (hm[1].toLowerCase() === 'title') title = hm[2].trim();
          else label = hm[2].trim();
          stack.length = 1;
          continue;
        }
      }

      while (stack.length > 1 && stack.at(-1).indent >= indent) stack.pop();
      const top = stack.at(-1);
      const parent = top.node;

      if (RAW.includes(parent.type)) {
        (parent.rows ||= []).push(trimmed);
        continue;
      }
      if (count >= MAX_NODES) {
        if (count === MAX_NODES) warnings.push(`more than ${MAX_NODES} elements, the rest is left out`);
        count++;
        continue;
      }
      const node = readLine(trimmed, parent.type);
      if (!node) continue;
      count++;
      parent.children.push(node);
      if (top.depth < MAX_DEPTH) stack.push({ indent, node, depth: top.depth + 1 });
    }
    nodes = root.children;
  }

  const ctx = { warnings, fields: [], names: new Set(), interactive: false };
  finish(nodes, ctx);
  return { title, label, nodes, fields: ctx.fields, interactive: ctx.interactive, warnings };
}

// Number of elements in a parsed tree (for the block status and tests).
export function countUiNodes(nodes = []) {
  return nodes.reduce((n, node) => n + 1 + countUiNodes(node.children || []), 0);
}
