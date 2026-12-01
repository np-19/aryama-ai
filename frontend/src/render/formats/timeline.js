import { headers, isRuleRow, pipeCells, stripBullet } from './common';

export const TIMELINE_STATUSES = ['done', 'now', ''];
// Words small models use instead of done / now / (blank).
const STATUS_ALIASES = {
  complete: 'done', completed: 'done', finished: 'done', '✓': 'done', '✔': 'done', x: 'done',
  current: 'now', active: 'now', doing: 'now', 'in progress': 'now', 'in-progress': 'now', ongoing: 'now',
  pending: '', todo: '', 'to do': '', next: '', planned: '', upcoming: '', later: '',
};

// ```timeline
// title header, then rows `When | What | done|now|`. The same When on consecutive rows
// is one group.
// → {title, groups:[{when, items:[{what, status}]}], warnings}
export function parseTimeline(lines) {
  const warnings = [];
  const { h, body } = headers(lines, ['title']);
  const groups = [];
  for (const line of body) {
    if (isRuleRow(line)) continue;
    const [when, what, st = ''] = pipeCells(stripBullet(line));
    if (!when || !what) { warnings.push(`skipped row "${line.trim()}": expected When | What | status`); continue; }
    let status = st.toLowerCase();
    if (Object.hasOwn(STATUS_ALIASES, status)) status = STATUS_ALIASES[status];
    if (!TIMELINE_STATUSES.includes(status)) {
      warnings.push(`unknown status "${st}", treated as pending`);
      status = '';
    }
    const item = { what, status };
    const g = groups.at(-1);
    if (g && g.when === when) g.items.push(item);
    else groups.push({ when, items: [item] });
  }
  return { title: h.title, groups, warnings };
}
