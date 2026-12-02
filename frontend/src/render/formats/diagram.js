// ```mermaid and ```svg: the body is passed through as code.
//   mermaid: an optional first line `title: …`, then Mermaid syntax.
//   svg:     one <svg> element; its <title> becomes the block title.
// → {title, code, diagram?, warnings}

const DIAGRAM_NAMES = {
  flowchart: 'flowchart', graph: 'flowchart', sequencediagram: 'sequence', classdiagram: 'class',
  statediagram: 'state', 'statediagram-v2': 'state', erdiagram: 'entity relation', journey: 'journey',
  gantt: 'gantt', pie: 'pie', mindmap: 'mind map', timeline: 'timeline', gitgraph: 'git graph',
  quadrantchart: 'quadrant', xychart: 'xy chart', 'xychart-beta': 'xy chart', sankey: 'sankey',
  'sankey-beta': 'sankey', requirementdiagram: 'requirement', c4context: 'c4', block: 'block',
  'block-beta': 'block', packet: 'packet', 'packet-beta': 'packet', kanban: 'kanban',
  architecture: 'architecture', 'architecture-beta': 'architecture', radar: 'radar', 'radar-beta': 'radar',
  treemap: 'treemap', 'treemap-beta': 'treemap',
};

export function parseMermaid(lines) {
  const body = [...(lines || [])].map((l) => String(l ?? '').replace(/\r$/, ''));
  let title;
  const first = body.findIndex((l) => l.trim());
  const tm = first >= 0 ? body[first].match(/^\s*title\s*:\s*(.+)$/i) : null;
  if (tm) {
    title = tm[1].trim();
    body.splice(first, 1);
  }
  const code = body.join('\n').trim();
  // Skip a front-matter or %% directive line when naming the diagram type.
  const head = code
    .split('\n')
    .map((l) => l.trim())
    .find((l) => l && !l.startsWith('%%') && l !== '---' && !/^[a-z]+\s*:/i.test(l));
  const word = (head || '').split(/\s+/)[0].toLowerCase();
  return { title, code, diagram: DIAGRAM_NAMES[word], warnings: code ? [] : ['empty diagram'] };
}

export function parseSvg(lines) {
  const code = (lines || []).join('\n').trim();
  const tm = code.match(/<title[^>]*>([^<]*)<\/title>/i);
  const warnings = /<svg[\s>]/i.test(code) ? [] : ['no <svg> element'];
  return { title: tm ? tm[1].trim() || undefined : undefined, code, warnings };
}
