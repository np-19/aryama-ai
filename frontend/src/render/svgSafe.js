import DOMPurify from 'dompurify';

// Model-written SVG, made safe to put inline in the page:
// - DOMPurify's SVG profile drops scripts, event handlers and unknown elements
// - no foreignObject, <image> or <a>; href only to #ids; url() only to #ids
//   (nothing loads from outside, so nothing leaks the user's IP)
// - <style> rules are scoped to this drawing (CSS in inline SVG is page-wide),
//   and @-rules are dropped
// - ids get a per-block prefix so two drawings can't clash
// - a viewBox is added from width/height so the drawing scales to the column
//
// → {svg: string, width, height} or null when there is no <svg> element.

const EXTERNAL_URL = /url\(\s*['"]?\s*(?!#)/i;

let purify = null;
function getPurify() {
  if (purify) return purify;
  purify = DOMPurify(window);
  purify.addHook('uponSanitizeAttribute', (_node, data) => {
    const name = data.attrName.toLowerCase();
    const value = String(data.attrValue || '');
    if ((name === 'href' || name === 'xlink:href') && !value.trim().startsWith('#')) data.keepAttr = false;
    if (EXTERNAL_URL.test(value)) data.keepAttr = false;
  });
  return purify;
}

function scopeCss(css, scope) {
  const flat = css
    .replace(/\/\*[\s\S]*?\*\//g, '')
    // @-rules, with one level of nested braces (@media, @keyframes, @font-face …)
    .replace(/@[^{;]*\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, '')
    .replace(/@[^;{]*;/g, '');
  return flat.replace(/([^{}]+)\{([^{}]*)\}/g, (_, sel, body) => {
    if (EXTERNAL_URL.test(body)) body = body.replace(/[^;]*url\([^)]*\)[^;]*;?/gi, '');
    const scoped = sel
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .map((s) => (/^(svg|:root)\b/i.test(s) ? s.replace(/^(svg|:root)/i, scope) : `${scope} ${s}`))
      .join(', ');
    return scoped ? `${scoped}{${body}}` : '';
  });
}

const num = (v) => {
  const n = parseFloat(String(v || ''));
  return Number.isFinite(n) && n > 0 ? n : null;
};

export function sanitizeSvg(source, prefix = 'svg') {
  if (typeof window === 'undefined' || !source) return null;
  const frag = getPurify().sanitize(String(source), {
    USE_PROFILES: { svg: true, svgFilters: true },
    ADD_TAGS: ['style', 'use'],
    FORBID_TAGS: ['foreignObject', 'image', 'a', 'script', 'iframe'],
    RETURN_DOM_FRAGMENT: true,
  });
  const svg = frag.querySelector('svg');
  if (!svg) return null;

  const rootId = `${prefix}-root`;
  svg.setAttribute('id', rootId);
  svg.setAttribute('xmlns', 'http://www.w3.org/2000/svg');

  const ids = new Map();
  for (const el of svg.querySelectorAll('[id]')) {
    if (el === svg) continue;
    const id = el.getAttribute('id');
    ids.set(id, `${prefix}-${id}`);
    el.setAttribute('id', `${prefix}-${id}`);
  }
  const fixRefs = (text) =>
    String(text)
      .replace(/url\(\s*(['"]?)#([^'")\s]+)\1\s*\)/g, (m, q, id) => (ids.has(id) ? `url(#${ids.get(id)})` : m))
      .replace(/^#(.+)$/, (m, id) => (ids.has(id) ? `#${ids.get(id)}` : m));
  for (const el of svg.querySelectorAll('*')) {
    for (const attr of [...el.attributes]) {
      if (attr.value.includes('#')) el.setAttribute(attr.name, fixRefs(attr.value));
    }
  }
  for (const style of svg.querySelectorAll('style')) {
    style.textContent = scopeCss(fixRefs(style.textContent || ''), `#${rootId}`);
  }

  let width = num(svg.getAttribute('width'));
  let height = num(svg.getAttribute('height'));
  const vb = (svg.getAttribute('viewBox') || '').trim().split(/[\s,]+/).map(Number);
  if (vb.length === 4 && vb.every(Number.isFinite) && vb[2] > 0 && vb[3] > 0) {
    width = vb[2];
    height = vb[3];
  } else if (width && height) {
    svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
  } else {
    width = width || 300;
    height = height || 150;
    svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
  }
  svg.removeAttribute('width');
  svg.removeAttribute('height');
  svg.removeAttribute('style');
  return { svg: svg.outerHTML, width, height };
}
