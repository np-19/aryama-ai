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

export function fitSvgNodeLabels(svg: SVGSVGElement): boolean {
  let changed = false;
  for (const label of svg.querySelectorAll('text')) {
    if (label.children.length || label.hasAttribute('textLength') || !label.getComputedTextLength) continue;
    const box = findLabelBox(label);
    if (!box) continue;
    const hasMark = label.previousElementSibling?.matches('image[data-diagram-logo]');
    const inset = NODE_LABEL_PADDING + (hasMark ? DIAGRAM_LOGO_SIZE + DIAGRAM_LOGO_GAP : 0);
    const available = Number(box.getAttribute('width')) - 2 * inset;
    if (label.getComputedTextLength() <= available) continue;

    label.setAttribute('textLength', String(available));
    label.setAttribute('lengthAdjust', 'spacingAndGlyphs');
    changed = true;
  }
  return changed;
}
