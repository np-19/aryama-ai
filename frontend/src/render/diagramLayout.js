export const DIAGRAM_FONT = 'system-ui, sans-serif';
export const DIAGRAM_NODE_FONT_SIZE = 13;
const LABEL_FONT_SIZE = 11;
const NODE_WIDTH = 146;

function textWidth() {
  const canvas = typeof OffscreenCanvas === 'function' && new OffscreenCanvas(1, 1).getContext('2d');
  return (text, size, weight = 400) => {
    if (!canvas) return Array.from(text).length * size;
    canvas.font = `${weight} ${size}px ${DIAGRAM_FONT}`;
    return canvas.measureText(text).width;
  };
}

function wrap(text, maxWidth, measure) {
  const lines = [];
  let line = '';
  for (const word of text.split(/\s+/u)) {
    if (line && measure(`${line} ${word}`) > maxWidth) {
      lines.push(line);
      line = '';
    }
    if (line) line += ' ';
    for (const character of word) {
      if (line && measure(line + character) > maxWidth) {
        lines.push(line);
        line = '';
      }
      line += character;
    }
  }
  if (line) lines.push(line);
  return lines;
}

function onBorder({ x, y }, node) {
  const tolerance = 1;
  const right = node.x + node.width;
  const bottom = node.y + node.height;
  const inX = x >= node.x - tolerance && x <= right + tolerance;
  const inY = y >= node.y - tolerance && y <= bottom + tolerance;
  return (inX && (Math.abs(y - node.y) <= tolerance || Math.abs(y - bottom) <= tolerance)) ||
    (inY && (Math.abs(x - node.x) <= tolerance || Math.abs(x - right) <= tolerance));
}

function rect(shape) {
  const { x, y, width, height } = shape;
  if (![x, y, width, height].every(Number.isFinite) || width <= 0 || height <= 0) {
    throw new Error('Invalid diagram bounds');
  }
  return { x, y, width, height };
}

export async function layoutDiagram(engine, model, direction) {
  const measure = textWidth();
  const nodes = model.nodes.map((node) => ({
    ...node,
    lines: wrap(node.label, NODE_WIDTH - 24, (s) => measure(s, DIAGRAM_NODE_FONT_SIZE, 600))
  }));
  const groups = model.groups.map((group) => ({
    ...group,
    lines: wrap(group.label, NODE_WIDTH - 8, (s) => measure(s, LABEL_FONT_SIZE, 600))
  }));
  const edges = model.edges.map((edge) => ({
    ...edge,
    lines: wrap(edge.label, 116, (s) => measure(s, LABEL_FONT_SIZE))
  }));
  const nodeShape = ({ id, lines }) => ({
    id: `node:${id}`, width: NODE_WIDTH, height: Math.max(52, lines.length * 16 + 22)
  });
  const graph = await engine.layout({
    id: 'diagram',
    layoutOptions: {
      'elk.algorithm': 'layered',
      'elk.direction': direction,
      'elk.hierarchyHandling': 'INCLUDE_CHILDREN',
      'elk.edgeRouting': 'ORTHOGONAL',
      'elk.json.shapeCoords': 'ROOT',
      'elk.json.edgeCoords': 'ROOT',
      'elk.padding': '[top=14,left=14,bottom=14,right=14]',
      'elk.spacing.nodeNode': '22',
      'elk.layered.spacing.nodeNodeBetweenLayers': '28'
    },
    children: [
      ...nodes.filter((node) => !node.group).map(nodeShape),
      ...groups.map((group) => ({
        id: `group:${group.id}`,
        layoutOptions: { 'elk.padding': `[top=${group.lines.length * 14 + 16},left=12,bottom=12,right=12]` },
        children: nodes.filter((node) => node.group === group.id).map(nodeShape)
      }))
    ],
    edges: edges.map(({ id, from, to, label, lines }) => ({
      id, sources: [`node:${from}`], targets: [`node:${to}`],
      labels: label ? [{ text: label, width: Math.max(...lines.map((s) => measure(s, LABEL_FONT_SIZE))) + 12, height: lines.length * 14 + 5 }] : []
    }))
  });

  const shapes = new Map();
  const routes = new Map();
  function collect(container) {
    for (const edge of container.edges || []) routes.set(edge.id, edge);
    for (const shape of container.children || []) {
      shapes.set(shape.id, rect(shape));
      collect(shape);
    }
  }
  collect(graph);

  const { width, height } = rect({ ...graph, x: 0, y: 0 });
  return {
    width: Math.ceil(width), height: Math.ceil(height),
    nodes: nodes.map((node) => ({ ...node, ...shapes.get(`node:${node.id}`) })),
    groups: groups.map((group) => ({ ...group, ...shapes.get(`group:${group.id}`) })),
    edges: edges.map((edge) => {
      const route = routes.get(edge.id);
      const sections = route?.sections || [];
      const fromId = `node:${edge.from}`;
      const toId = `node:${edge.to}`;
      const first = sections.find((section) => section.incomingShape === fromId) || sections[0];
      const last = sections.find((section) => section.outgoingShape === toId) || sections.at(-1);
      const label = route?.labels?.[0];
      if (!first || !onBorder(first.startPoint, shapes.get(fromId)) ||
        !onBorder(last.endPoint, shapes.get(toId)) || (edge.label && !label)) {
        throw new Error('A diagram connection could not be placed');
      }
      const paths = sections.map((section) => ({
        arrow: section === last,
        points: [section.startPoint, ...(section.bendPoints || []), section.endPoint].map(({ x, y }) => {
          if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error('Invalid diagram connection');
          return `${x},${y}`;
        }).join(' ')
      }));
      return { ...edge, paths, labelPosition: label ? rect(label) : null };
    })
  };
}
