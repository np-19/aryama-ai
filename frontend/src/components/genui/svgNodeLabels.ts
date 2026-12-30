import { getDiagramIconifyUrl } from './diagramIconify';

const NODE_LABEL_PADDING = 10;
const DIAGRAM_LOGO_SIZE = 16;
const DIAGRAM_LOGO_GAP = 6;

function findLabelBox(label: SVGTextElement): SVGRectElement | undefined {
  if (label.getAttribute('text-anchor') !== 'middle' || label.hasAttribute('transform') || label.closest('defs, clipPath, mask, marker, pattern, symbol')) {
    return;
  }
  const x = Number(label.getAttribute('x'));
  const y = Number(label.getAttribute('y'));
  const boxes = Array.from(label.parentElement?.children ?? []) as SVGRectElement[];
  return boxes.find((box) => {
    if (box.localName !== 'rect' || box.hasAttribute('transform')) return false;
    const left = Number(box.getAttribute('x'));
    const top = Number(box.getAttribute('y'));
    const width = Number(box.getAttribute('width'));
    const height = Number(box.getAttribute('height'));
    return width >= 40 && height >= 20 && Math.abs(x - (left + width / 2)) <= 2 && y > top && y < top + height;
  });
}

export function colorSvgNodes(svg: SVGSVGElement): void {
  for (const label of svg.querySelectorAll('text')) {
    const ramp = label.getAttribute('fill')?.match(/^var\(--viz-(accent|teal|amber|coral|purple|sky)-ink[,)]/)?.[1];
    if (!ramp) continue;
    const box = findLabelBox(label);
    if (box?.getAttribute('fill') !== 'var(--viz-surface)' || box.style.fill) continue;
    box.setAttribute('fill', `var(--viz-${ramp}-fill)`);
    if (box.getAttribute('stroke') === 'var(--viz-line)' && !box.style.stroke) {
      box.setAttribute('stroke', `var(--viz-${ramp}-stroke)`);
    }
  }
}

export function addSvgNodeLogos(svg: SVGSVGElement): void {
  const markedBoxes = new Set<SVGRectElement>();
  for (const label of svg.querySelectorAll<SVGTextElement>('text[data-iconify]')) {
    const source = getDiagramIconifyUrl(label.getAttribute('data-iconify'));
    if (!source || label.children.length || label.hasAttribute('textLength')) continue;
    const box = findLabelBox(label);
    if (!box || markedBoxes.has(box) || Number(box.getAttribute('width')) < 116 || Number(box.getAttribute('height')) < 30) continue;

    const image = svg.ownerDocument.createElementNS(svg.namespaceURI, 'image');
    image.setAttribute('href', source);
    image.setAttribute('data-diagram-logo', '');
    image.setAttribute('aria-hidden', 'true');
    image.setAttribute('x', String(Number(box.getAttribute('x')) + NODE_LABEL_PADDING));
    image.setAttribute('y', String(Number(label.getAttribute('y')) - 12));
    image.setAttribute('width', String(DIAGRAM_LOGO_SIZE));
    image.setAttribute('height', String(DIAGRAM_LOGO_SIZE));
    label.before(image);
    markedBoxes.add(box);
  }
}

interface LabelRow {
  label: SVGTextElement;
  x: number;
  y: number;
  bounds: DOMRect;
}

// Only reflow a single aligned column. Independent columns, icons and diagrams
// with individually positioned glyphs should keep their authored coordinates.
function fitRows(box: SVGRectElement, rows: LabelRow[]): boolean {
  if (rows.some(({ x, label }) => Math.abs(x - rows[0].x) > 2 ||
    label.previousElementSibling?.matches('image[data-diagram-logo]') ||
    label.querySelector('tspan[y]'))) return false;

  rows.sort((a, b) => a.y - b.y);
  const top = Number(box.getAttribute('y')) + 4;
  const bottom = top + Number(box.getAttribute('height')) - 8;
  if (rows[0].y >= bottom || rows.some((row, i) => i && row.y === rows[i - 1].y)) return false;

  // Use spare space between sections first, keeping the first rows in place.
  const positions: number[] = [];
  let next = top;
  for (const { bounds } of rows) {
    const start = Math.max(next, bounds.y);
    positions.push(start);
    next = start + bounds.height + 1;
  }
  let limit = bottom;
  for (let i = rows.length - 1; i >= 0; i--) {
    positions[i] = Math.min(positions[i], limit - rows[i].bounds.height);
    limit = positions[i] - 1;
  }
  if (positions[0] < top) return false;

  let changed = false;
  rows.forEach(({ label, y, bounds }, i) => {
    const shift = positions[i] - bounds.y;
    if (Math.abs(shift) < 0.01) return;
    label.setAttribute('y', String(y + shift));
    changed = true;
  });
  return changed;
}

export function fitSvgNodeLabels(svg: SVGSVGElement): boolean {
  const groups = new Map<SVGRectElement, LabelRow[]>();
  const widths = new Map<SVGTextContentElement, number>();
  for (const label of svg.querySelectorAll('text')) {
    if (!label.getComputedTextLength || !label.hasAttribute('x') || !label.hasAttribute('y') ||
      label.matches('[transform], [rotate], [dx], [dy]') ||
      label.closest('defs, clipPath, mask, marker, pattern, symbol') ||
      label.querySelector(':not(tspan), tspan:not([x]), tspan[transform]')) continue;
    const x = Number(label.getAttribute('x'));
    const y = Number(label.getAttribute('y'));
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    const bounds = label.getBBox?.();
    const anchor = getComputedStyle(label).textAnchor || label.getAttribute('text-anchor') || 'start';
    // Match the smallest enclosing sibling in the same coordinate system.
    // A final baseline can fall just outside the border of a crowded card.
    let box: SVGRectElement | undefined;
    let area = Infinity;
    for (const rect of label.parentElement!.children) {
      if (rect.localName !== 'rect' || rect.hasAttribute('transform')) continue;
      const left = Number(rect.getAttribute('x'));
      const top = Number(rect.getAttribute('y'));
      const w = Number(rect.getAttribute('width'));
      const h = Number(rect.getAttribute('height'));
      if (!(w >= 40 && h >= 20 && x > left && x < left + w && y > top && w * h < area)) continue;
      if (y >= top + h && !(bounds && bounds.y < top + h &&
        groups.get(rect as SVGRectElement)?.some(row => row.x === x))) continue;
      box = rect as SVGRectElement;
      area = w * h;
    }
    if (!box) continue;
    if (bounds?.height) {
      const rows = groups.get(box) ?? [];
      rows.push({ label, x, y, bounds });
      groups.set(box, rows);
    }
    // Keep width-constrained rows in the stack when web fonts finish loading.
    if (label.hasAttribute('textLength')) continue;
    const inset = NODE_LABEL_PADDING + (label.previousElementSibling?.matches('image[data-diagram-logo]')
      ? DIAGRAM_LOGO_SIZE + DIAGRAM_LOGO_GAP : 0);
    const left = Number(box.getAttribute('x'));
    const right = left + Number(box.getAttribute('width'));
    for (const line of label.children.length ? label.querySelectorAll('tspan') : [label]) {
      if (line.hasAttribute('textLength')) continue;
      const origin = Number(line.getAttribute('x'));
      if (!(origin > left && origin < right)) continue;
      const before = origin - left - inset;
      const after = right - origin - inset;
      const available = anchor === 'middle' ? 2 * Math.min(before, after) : anchor === 'end' ? before : after;
      if (available > 0 && line.getComputedTextLength() > available) widths.set(line, available);
    }
  }

  // Batch writes after measuring so the browser can reuse the same layout.
  for (const [line, width] of widths) {
    line.setAttribute('textLength', String(width));
    line.setAttribute('lengthAdjust', 'spacingAndGlyphs');
  }
  let changed = widths.size > 0;
  for (const [box, rows] of groups) {
    if (fitRows(box, rows)) changed = true;
  }
  return changed;
}
