import { type CSSProperties, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { CodeXml, Download, Expand, Minus, Plus, X } from 'lucide-react';
import { toast } from 'sonner';
import { IconButton } from '../ui/IconButton';
import { Modal } from '../ui/Modal';
import { PlainButton } from '../ui/ListRow';
import { CodeBlock } from '../chat/renderer/CodeBlock';
import { getThemeVizTokens, getVizHue, type ThemeVizVars } from './bridge';
import { addSvgNodeLogos, colorSvgNodes, fitSvgNodeLabels } from './svgNodeLabels';

const BLOCKED_TAGS = new Set(['script', 'foreignobject', 'iframe', 'object', 'embed']);
const SHAPE_TAGS = new Set(['rect', 'circle', 'ellipse', 'polygon', 'path']);
const LIGHT_FILL_RE = /^(?:white|#fff(?:fff)?|#f[0-9a-f]f[0-9a-f]f[0-9a-f]|#e[8-9a-f]e[8-9a-f]e[8-9a-f]|rgb\(\s*2[45]\d\s*,\s*2[45]\d\s*,\s*2[45]\d\s*\))$/i;
const DARK_TEXT_RE = /^(?:black|#000(?:000)?|#[0-2][0-9a-f][0-2][0-9a-f][0-2][0-9a-f]|rgb\(\s*[0-3]?\d\s*,\s*[0-3]?\d\s*,\s*[0-3]?\d\s*\))$/i;

export interface SanitizedSvg {
  markup: string;
  title: string;
}

export interface SvgBlockProps {
  code: string;
  title?: string;
  streaming?: boolean;
}

function hashSvgScope(str: string): string {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `s${(h >>> 0).toString(36)}`;
}

function scopeSvgStyleCss(css: string, scopeAttr: string): string {
  // Strip comments and unsafe @import / external URLs before scoping.
  const cleaned = String(css || '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/@import\b[^;]*;?/gi, '')
    .replace(/url\s*\(\s*['"]?\s*(?:https?:|javascript:|\/\/)[^)]*\)/gi, 'none');

  // Prefix every top-level CSS rule selector with the unique SVG scope attribute
  // so inline SVG <style> tags can NEVER leak onto page icons or other elements.
  return cleaned.replace(/([^{}@]+)\{/g, (match, selectorGroup: string) => {
    const trimmed = selectorGroup.trim();
    if (!trimmed || /^(?:from|to|\d+%)$/i.test(trimmed)) return match;
    const scoped = trimmed
      .split(',')
      .map((sel) => {
        const s = sel.trim();
        if (!s) return '';
        if (/^(?:svg|:root|\*)$/i.test(s)) return `${scopeAttr}`;
        return `${scopeAttr} ${s}`;
      })
      .filter(Boolean)
      .join(', ');
    return scoped ? `${scoped} {` : match;
  });
}

function prepareStreamingSvg(raw: string): string | null {
  const trimmed = String(raw || '').trim();
  if (!/^<svg\b/i.test(trimmed)) return null;
  const lastGt = trimmed.lastIndexOf('>');
  if (lastGt < 0) return null;
  let candidate = trimmed.slice(0, lastGt + 1);
  const openDefs = (candidate.match(/<defs\b/gi) || []).length;
  const closeDefs = (candidate.match(/<\/defs\s*>/gi) || []).length;
  if (openDefs !== closeDefs) return null;
  const openG = (candidate.match(/<g\b(?![^>]*\/>)/gi) || []).length;
  const closeG = (candidate.match(/<\/g\s*>/gi) || []).length;
  if (openG > closeG) candidate += '</g>'.repeat(openG - closeG);
  if (!/<\/svg\s*>\s*$/i.test(candidate)) candidate += '</svg>';
  return candidate;
}

export function sanitizeSvg(raw: string, streaming = false, isDark = false): SanitizedSvg | null {
  if (typeof raw !== 'string' || !raw.trim() || raw.length > 48000) return null;
  const input = streaming ? prepareStreamingSvg(raw) : raw.trim();
  if (!input) return null;
  try {
    const doc = new DOMParser().parseFromString(input, 'image/svg+xml');
    if (doc.querySelector('parsererror')) return null;
    const root = doc.documentElement as unknown as SVGSVGElement | null;
    if (!root || root.tagName.toLowerCase() !== 'svg') return null;

    const extractedTitle = root.querySelector('title')?.textContent?.trim() || '';
    const scopeId = hashSvgScope(input);
    const scopeAttr = `[data-svg-scope="${scopeId}"]`;
    let hasStyleTag = false;

    const walk = (node: Element): void => {
      const tag = node.tagName ? node.tagName.toLowerCase() : '';
      if (tag === 'style') {
        hasStyleTag = true;
        node.textContent = scopeSvgStyleCss(node.textContent || '', scopeAttr);
        return;
      }
      for (const child of Array.from(node.children || [])) {
        if (BLOCKED_TAGS.has(child.tagName.toLowerCase())) {
          child.remove();
          continue;
        }
        walk(child);
      }
      for (const attr of Array.from(node.attributes || [])) {
        const name = attr.name.toLowerCase();
        const val = String(attr.value || '').trim();
        if (name.startsWith('on')) {
          node.removeAttribute(attr.name);
        } else if (
          (name === 'href' || name === 'xlink:href' || name === 'src') &&
          /^(?:javascript:|data:text\/html|https?:|\/\/)/i.test(val)
        ) {
          node.removeAttribute(attr.name);
        } else if (/javascript:|url\s*\(\s*['"]?\s*(?:https?:|javascript:)/i.test(val)) {
          node.removeAttribute(attr.name);
        } else if (isDark && name === 'fill') {
          if (SHAPE_TAGS.has(tag) && LIGHT_FILL_RE.test(val)) {
            node.setAttribute('fill', 'var(--viz-surface)');
          } else if ((tag === 'text' || tag === 'tspan') && DARK_TEXT_RE.test(val)) {
            node.setAttribute('fill', 'var(--viz-ink)');
          }
        }
      }
    };

    walk(root);
    colorSvgNodes(root);
    addSvgNodeLogos(root);
    if (hasStyleTag) {
      root.setAttribute('data-svg-scope', scopeId);
    }
    root.setAttribute('width', '100%');
    root.removeAttribute('height');
    if (!root.getAttribute('font-family')) {
      root.setAttribute('font-family', '"Overpass", ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif');
    }
    root.style.display = 'block';
    root.style.maxWidth = '100%';
    root.style.height = 'auto';
    root.style.color = 'var(--viz-ink)';
    return { markup: new XMLSerializer().serializeToString(root), title: extractedTitle };
  } catch {
    return null;
  }
}

function buildStandaloneSvg(svgMarkup: string, vars: ThemeVizVars): string {
  const cssVars = Object.entries(vars)
    .map(([k, v]) => `${k}:${v};`)
    .join('');
  try {
    const doc = new DOMParser().parseFromString(svgMarkup, 'image/svg+xml');
    const root = doc.documentElement;
    if (root && root.tagName.toLowerCase() === 'svg') {
      const existing = root.getAttribute('style') || '';
      root.setAttribute('style', `${cssVars}${existing}`);
      return new XMLSerializer().serializeToString(root);
    }
  } catch {
    // Fall back to safe regex merge below.
  }
  if (/<svg\b[^>]*\sstyle="/i.test(svgMarkup)) {
    return svgMarkup.replace(/(<svg\b[^>]*\sstyle=")/i, `$1${cssVars}`);
  }
  return svgMarkup.replace(/<svg\b/, `<svg style="${cssVars}"`);
}

function downloadSvgFile(svgMarkup: string, title: string, vars: ThemeVizVars): void {
  const standalone = buildStandaloneSvg(svgMarkup, vars);
  const blob = new Blob([standalone], { type: 'image/svg+xml;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `${(title || 'diagram').toLowerCase().replace(/[^a-z0-9]+/g, '-')}.svg`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

async function downloadPngFile(svgMarkup: string, title: string, vars: ThemeVizVars): Promise<void> {
  try {
    const doc = new DOMParser().parseFromString(svgMarkup, 'image/svg+xml');
    const root = doc.documentElement;
    const vb = (root.getAttribute('viewBox') || '0 0 680 360').split(/[ ,]+/).map(Number);
    const width = vb[2] > 0 ? vb[2] : 680;
    const height = vb[3] > 0 ? vb[3] : 360;
    root.setAttribute('width', String(width));
    root.setAttribute('height', String(height));
    const standalone = buildStandaloneSvg(new XMLSerializer().serializeToString(root), vars);
    const svgBlob = new Blob([standalone], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(svgBlob);
    const img = new Image();
    img.src = url;
    await img.decode();
    const scale = Math.min(3, 4096 / Math.max(width, height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(width * scale);
    canvas.height = Math.ceil(height * scale);
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      URL.revokeObjectURL(url);
      throw new Error('2D context unavailable');
    }
    ctx.fillStyle = vars['--viz-surface'] || '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    URL.revokeObjectURL(url);
    const pngBlob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve));
    if (!pngBlob) throw new Error('Could not encode PNG');
    const link = document.createElement('a');
    link.href = URL.createObjectURL(pngBlob);
    link.download = `${(title || 'diagram').toLowerCase().replace(/[^a-z0-9]+/g, '-')}.png`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 5000);
  } catch {
    toast.error('Could not export SVG as PNG.');
  }
}

export default function SvgBlock({ code, title, streaming = false }: SvgBlockProps) {
  const [showCode, setShowCode] = useState(false);
  const [open, setOpen] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [themeTick, setThemeTick] = useState(0);
  const [fitted, setFitted] = useState<{ source: string; markup: string } | null>(null);
  const previewRef = useRef<HTMLDivElement>(null);
  const lastFrameRef = useRef<{ title?: string; svg: SanitizedSvg } | null>(null);

  useEffect(() => {
    const observer = new MutationObserver(() => setThemeTick((t) => t + 1));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-accent'] });
    return () => observer.disconnect();
  }, []);

  const tokens = useMemo(() => {
    void themeTick;
    return getThemeVizTokens();
  }, [themeTick]);

  const parsed = useMemo(() => sanitizeSvg(code, streaming, tokens.isDark), [code, streaming, tokens.isDark]);
  const lastFrame = lastFrameRef.current;
  const frame = parsed ?? (streaming && lastFrame?.title === title ? lastFrame?.svg : null);
  const source = frame?.markup || null;
  const safeSvg = fitted && fitted.source === source ? fitted.markup : source;
  const displayTitle = title || frame?.title || 'Visual diagram';

  useLayoutEffect(() => {
    if (!streaming || lastFrameRef.current?.title !== title) lastFrameRef.current = null;
    if (streaming && parsed) lastFrameRef.current = { title, svg: parsed };
  }, [parsed, streaming, title]);

  useLayoutEffect(() => {
    if (!source || showCode || streaming) return;
    let cancelled = false;
    const fitLabels = () => {
      const svg = previewRef.current?.querySelector('svg');
      if (!cancelled && svg && fitSvgNodeLabels(svg)) {
        setFitted({ source, markup: new XMLSerializer().serializeToString(svg) });
      }
    };
    fitLabels();
    void document.fonts?.ready.then(fitLabels);
    return () => { cancelled = true; };
  }, [source, showCode, streaming]);

  if (!safeSvg) {
    if (streaming) {
      return (
        <div role="status" className="my-3 flex items-center gap-2 rounded-surface border border-line bg-panel px-4 py-3 text-small text-muted">
          <span className="size-1.5 animate-pulse rounded-full bg-accent" />
          Drawing {displayTitle}…
        </div>
      );
    }
    return (
      <details className="my-3 rounded-surface border border-line bg-panel p-3 text-small text-muted">
        <summary className="cursor-pointer font-medium text-ink">
          {displayTitle} · Invalid SVG source
        </summary>
        <div className="mt-2">
          <CodeBlock language="svg">{code}</CodeBlock>
        </div>
      </details>
    );
  }

  const headerHue = getVizHue(5, tokens.isDark);

  return (
    <section
      aria-label={displayTitle}
      style={tokens.vars as CSSProperties}
      className="genui-inline relative min-w-0"
    >
      <div className="mb-4 flex min-h-8 items-center justify-between gap-3">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          {(title || frame?.title) && (
            <h4 className="genui-title min-w-0 text-ink">{displayTitle}</h4>
          )}
          {streaming && (
            <span
              role="status"
              className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11.5px] font-medium"
              style={{ backgroundColor: headerHue.badgeBg, color: headerHue.badgeText }}
            >
              <span className="size-1.5 animate-pulse rounded-full" style={{ backgroundColor: headerHue.dot }} />
              Drawing…
            </span>
          )}
        </div>
        {!streaming && (
          <div className="genui-actions">
            <IconButton size="sm" label="View SVG source" pressed={showCode} onClick={() => setShowCode((v) => !v)}>
              <CodeXml className="size-3.5" />
            </IconButton>
            <IconButton size="sm" label="Download SVG" onClick={() => downloadSvgFile(safeSvg, displayTitle, tokens.vars)}>
              <Download className="size-3.5" />
            </IconButton>
            <IconButton size="sm" label="Expand visual" onClick={() => setOpen(true)}>
              <Expand className="size-3.5" />
            </IconButton>
          </div>
        )}
      </div>

      {showCode && !streaming ? (
        <CodeBlock language="svg">{code}</CodeBlock>
      ) : (
        <div
          ref={previewRef}
          className={streaming ? undefined : 'cursor-zoom-in'}
          onClick={streaming ? undefined : () => setOpen(true)}
          role="img"
          aria-label={displayTitle}
          dangerouslySetInnerHTML={{ __html: safeSvg }}
        />
      )}

      <Modal
        open={open}
        onClose={() => {
          setOpen(false);
          setZoom(1);
        }}
        align="fullscreen"
        ariaLabel={displayTitle}
        className="flex flex-col"
      >
        <div className="flex items-center gap-1 border-b border-line p-3">
          <span className="mr-auto truncate font-medium">{displayTitle}</span>
          <IconButton label="Zoom out" disabled={zoom <= 0.5} onClick={() => setZoom((z) => z - 0.25)}>
            <Minus />
          </IconButton>
          <PlainButton className="shrink-0 text-small tabular-nums" aria-label="Reset zoom" onClick={() => setZoom(1)}>
            {Math.round(zoom * 100)}%
          </PlainButton>
          <IconButton label="Zoom in" disabled={zoom >= 3} onClick={() => setZoom((z) => z + 0.25)}>
            <Plus />
          </IconButton>
          <IconButton label="Download PNG" onClick={() => downloadPngFile(safeSvg, displayTitle, tokens.vars)}>
            <Download />
          </IconButton>
          <IconButton label="Close" onClick={() => { setOpen(false); setZoom(1); }}>
            <X />
          </IconButton>
        </div>
        <div className="min-h-0 flex-1 overflow-auto bg-panel p-6" style={tokens.vars as CSSProperties}>
          <div
            className="mx-auto transition-transform"
            style={{ width: `${zoom * 100}%`, maxWidth: zoom === 1 ? '920px' : 'none' }}
            dangerouslySetInnerHTML={{ __html: safeSvg }}
          />
        </div>
      </Modal>
    </section>
  );
}
