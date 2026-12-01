import { headers, looksLikeJSON, pipeCells, str, truthy, tryJSON } from './common';

const OPTION = /^\s*(?:[-*•]|\d+[.)])\s+/;

// ```choices
// question / multi headers, then rows `- Label | description`.
// → {question, multi, options:[{label, description}], warnings}
export function parseChoices(lines, arg = '') {
  const warnings = [];
  const argMulti = /\bmulti\b/i.test(arg);

  if (looksLikeJSON(lines)) {
    const j = tryJSON(lines);
    if (!j || Array.isArray(j)) return { question: undefined, multi: argMulti, options: [], warnings: j ? ['JSON must be an object'] : [] };
    const options = [];
    for (const o of Array.isArray(j.options) ? j.options : []) {
      const label = typeof o === 'object' && o ? str(o.label) : str(o);
      if (!label) { warnings.push('skipped an option with no label'); continue; }
      options.push({ label, description: typeof o === 'object' ? str(o.description) : undefined });
    }
    return { question: str(j.question), multi: argMulti || j.multi === true || truthy(j.multi), options, warnings };
  }

  const { h, body } = headers(lines, ['question', 'multi']);
  const options = [];
  for (const line of body) {
    if (!OPTION.test(line)) { warnings.push(`skipped line "${line.trim()}": options start with "- "`); continue; }
    const [label, description] = pipeCells(line.replace(OPTION, ''));
    if (!label) continue;
    options.push({ label, description: description || undefined });
  }
  return { question: h.question, multi: argMulti || truthy(h.multi), options, warnings };
}
