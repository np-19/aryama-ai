import { cells, headers, slug, stripBullet, truthy } from './common';

export const FIELD_TYPES = ['text', 'textarea', 'number', 'select', 'radio', 'checkbox', 'date'];
// Names small models reach for, mapped to the supported types.
const ALIASES = {
  string: 'text', email: 'text', url: 'text', tel: 'text', phone: 'text',
  long: 'textarea', paragraph: 'textarea', multiline: 'textarea',
  int: 'number', integer: 'number', float: 'number',
  dropdown: 'select', choice: 'select',
  bool: 'checkbox', boolean: 'checkbox', toggle: 'checkbox', checkboxes: 'checkbox',
};

// `Label: type [opt, opt] = default, required` → field or null.
function parseField(line) {
  const s = stripBullet(line);
  const i = s.indexOf(':');
  if (i <= 0) return null;
  const label = s.slice(0, i).replace(/\*\*/g, '').trim();
  let rest = s.slice(i + 1).trim();
  const tm = rest.match(/^([a-z]+)\b/i);
  if (!tm) return null;
  const word = tm[1].toLowerCase();
  const type = FIELD_TYPES.includes(word) ? word : ALIASES[word];
  if (!type) return null;
  rest = rest.slice(tm[0].length).trim();
  let options = [];
  const om = rest.match(/^\[(.*?)\]/);
  if (om) {
    options = cells(om[1], ',').filter(Boolean);
    rest = rest.slice(om[0].length).trim();
  }
  let required = false;
  const rm = rest.match(/(?:^|,)\s*\(?required\)?\s*$/i);
  if (rm) {
    required = true;
    rest = rest.slice(0, rm.index).trim();
  }
  // Anything left must be the default; other text means this isn't a field line.
  if (rest && !rest.startsWith('=')) return null;
  const def = rest.slice(1).trim().replace(/^"(.*)"$/, '$1');
  return { label, type, options, def, required };
}

// ```form
// title / description / submit headers, then fields `Label: type [opt, opt] = default, required`.
// → {title, description, submit, fields:[{label, name, type, options, default, required}], warnings}
// `default` is a string, except checkbox: boolean for a single yes/no, array for options.
export function parseForm(lines) {
  const warnings = [];
  // "Description: textarea" is a field, not the form's description.
  const { h, body } = headers(lines, ['title', 'description', 'submit'], (line) => !!parseField(line));
  const fields = [];
  const used = new Set();
  for (const line of body) {
    const f = parseField(line);
    if (!f || !f.label) { warnings.push(`skipped line "${line.trim()}": expected Label: type`); continue; }
    let { type } = f;
    if ((type === 'select' || type === 'radio') && !f.options.length) {
      warnings.push(`"${f.label}" is a ${type} with no options, shown as text`);
      type = 'text';
    }
    let def = f.def;
    if (type === 'checkbox') def = f.options.length ? cells(f.def, ',').filter(Boolean) : truthy(f.def);
    else if (f.options.length && def && !f.options.includes(def)) {
      warnings.push(`default "${def}" for "${f.label}" is not one of its options`);
      def = '';
    }
    let name = slug(f.label);
    for (let n = 2; used.has(name); n++) name = `${slug(f.label)}_${n}`;
    used.add(name);
    fields.push({ label: f.label, name, type, options: f.options, default: def, required: f.required });
  }
  return { title: h.title, description: h.description, submit: h.submit || 'Submit', fields, warnings };
}
