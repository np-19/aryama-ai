import { headers, pipeCells } from './common';

const ID = /^[a-z][a-z0-9_-]{0,31}$/i;
const NODE_KINDS = new Set(['step', 'decision', 'outcome', 'external']);
const LIMITS = { nodes: 18, edges: 30, groups: 4 };

// `diagram flow|architecture` uses pipe-separated node, edge and group rows.
// Keep readable rows for the fallback, even when the full graph is invalid.
export function parseNativeDiagram(lines, arg = '') {
  const type = arg.trim().toLowerCase() || 'flow';
  const warnings = [];
  const nodes = [];
  const edges = [];
  const groups = [];
  const model = { type, nodes, edges, groups, warnings };
  if (lines.length > 90 || lines.join('\n').length > 16000) {
    warnings.push('This diagram exceeds the input size limit.');
    return model;
  }

  const { h, body } = headers(lines, ['title']);
  model.title = h.title;
  if (!['flow', 'architecture'].includes(type)) warnings.push('Use a flow or architecture diagram.');
  if (h.title?.length > 100) warnings.push('The diagram title is longer than 100 characters.');

  const ids = new Set();
  function claim(id, row) {
    if (!ID.test(id || '')) warnings.push(`Row ${row} has an invalid ID.`);
    else if (ids.has(id)) warnings.push(`Row ${row} repeats the ID “${id}”.`);
    else {
      ids.add(id);
      return true;
    }
    return false;
  }

  for (const [index, line] of body.entries()) {
    const row = index + 1;
    const [command, ...cells] = pipeCells(line);
    if (command === 'node') {
      const [id, label, kind = '', group = '', detail = ''] = cells;
      if (!label || cells.length > 5) warnings.push(`Row ${row} needs a node ID and label.`);
      else if (claim(id, row)) {
        if (kind && !NODE_KINDS.has(kind)) warnings.push(`Node “${id}” has an unknown role.`);
        if (label.length > 72 || detail.length > 180) warnings.push(`Node “${id}” has an oversized label or description.`);
        nodes.push({ id, label, kind: kind || 'step', group, detail });
      }
    } else if (command === 'group') {
      const [id, label] = cells;
      if (!label || cells.length !== 2) warnings.push(`Row ${row} needs a group ID and label.`);
      else if (claim(id, row)) {
        if (label.length > 72) warnings.push(`Group “${id}” has an oversized label.`);
        groups.push({ id, label });
      }
    } else if (command === 'edge') {
      const [from, to, label = ''] = cells;
      if (!ID.test(from || '') || !ID.test(to || '') || cells.length > 3) warnings.push(`Row ${row} needs valid source and target IDs.`);
      else {
        if (label.length > 42) warnings.push(`Row ${row} has an oversized connection label.`);
        edges.push({ id: `edge-${edges.length}`, from, to, label });
      }
    } else {
      warnings.push(`Row ${row} must start with node, edge, or group.`);
    }
  }

  for (const [kind, max] of Object.entries(LIMITS)) {
    if (model[kind].length > max) warnings.push(`This diagram supports at most ${max} ${kind}.`);
  }
  if (nodes.length < 2 || edges.length === 0) warnings.push('A diagram needs at least two nodes and one connection.');
  const groupIds = new Set(groups.map((group) => group.id));
  const nodeIds = new Set(nodes.map((node) => node.id));
  const usedGroups = new Set(nodes.map((node) => node.group).filter(Boolean));
  for (const group of usedGroups) {
    if (!groupIds.has(group)) warnings.push(`Group “${group}” is undefined.`);
  }
  for (const group of groups) {
    if (!usedGroups.has(group.id)) warnings.push(`Group “${group.id}” has no nodes.`);
  }
  const connections = new Set();
  for (const { from, to, label } of edges) {
    if (!nodeIds.has(from) || !nodeIds.has(to)) warnings.push(`Connection “${from} → ${to}” refers to an undefined node.`);
    const key = JSON.stringify([from, to, label]);
    if (connections.has(key)) warnings.push(`Connection “${from} → ${to}” is duplicated.`);
    connections.add(key);
  }
  return model;
}
