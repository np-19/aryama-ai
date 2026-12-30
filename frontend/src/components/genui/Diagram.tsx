import { useEffect, useState } from 'react';
import { CodeXml, Download, Expand, Minus, Plus, X } from 'lucide-react';
import { toast } from 'sonner';
import { IconButton } from '../ui/IconButton';
import { Modal } from '../ui/Modal';
import { PlainButton } from '../ui/ListRow';
import { CodeBlock } from '../chat/renderer/CodeBlock';
import { getChartPalette, getThemeVizTokens } from './bridge';

let nextId = 0;

interface RenderedDiagram {
  url: string;
  width: number;
  height: number;
  bg: string;
}

interface DiagramResult {
  key: string;
  image?: RenderedDiagram;
}

export interface DiagramProps {
  source: string;
  title?: string;
}

async function renderMermaid(source: string): Promise<RenderedDiagram> {
  const trimmed = String(source ?? '').trim();
  if (
    trimmed.length > 12000 ||
    !/^(flowchart|graph|sequenceDiagram|classDiagram|stateDiagram(?:-v2)?|erDiagram|mindmap|gantt|timeline|gitGraph)\b/i.test(trimmed) ||
    /%%\s*\{|\b(?:click|linkStyle|classDef|style|href|callback)\s|<\/?[a-z]|(?:https?|data|javascript):|url\s*\(|@\s*\(/i.test(trimmed)
  ) {
    throw Error('Unsupported diagram');
  }
  const { default: mermaid } = await import('mermaid');
  const { isDark, vars } = getThemeVizTokens();
  const palette = getChartPalette(isDark, vars['--accent']);
  const edgeColor = isDark ? '#7c8698' : '#64748b';
  const labelBg = isDark ? '#202229' : '#f6f8fb';

  mermaid.initialize({
    startOnLoad: false,
    securityLevel: 'strict',
    htmlLabels: false,
    suppressErrorRendering: true,
    maxEdges: 120,
    maxTextSize: 12000,
    flowchart: {
      nodeSpacing: 38,
      rankSpacing: 46,
      padding: 16,
      curve: 'basis'
    },
    theme: 'base',
    themeVariables: {
      darkMode: isDark,
      fontFamily: '"Overpass", ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif',
      fontSize: '14px',
      background: 'transparent',
      primaryColor: vars['--viz-accent-fill'],
      primaryTextColor: vars['--viz-accent-ink'],
      primaryBorderColor: vars['--viz-accent-stroke'],
      secondaryColor: vars['--viz-teal-fill'],
      secondaryTextColor: vars['--viz-teal-ink'],
      secondaryBorderColor: vars['--viz-teal-stroke'],
      tertiaryColor: vars['--viz-purple-fill'],
      tertiaryTextColor: vars['--viz-purple-ink'],
      tertiaryBorderColor: vars['--viz-purple-stroke'],
      noteBkgColor: vars['--viz-amber-fill'],
      noteBorderColor: vars['--viz-amber-stroke'],
      noteTextColor: vars['--viz-amber-ink'],
      actorBkg: vars['--viz-accent-fill'],
      actorBorder: vars['--viz-accent-stroke'],
      actorTextColor: vars['--viz-accent-ink'],
      signalColor: edgeColor,
      signalTextColor: vars['--viz-ink'],
      activationBkgColor: vars['--viz-teal-fill'],
      activationBorderColor: vars['--viz-teal-stroke'],
      lineColor: edgeColor,
      textColor: vars['--viz-ink'],
      edgeLabelBackground: labelBg,
      clusterBkg: isDark ? 'rgba(255,255,255,0.03)' : 'rgba(15,23,42,0.025)',
      clusterBorder: vars['--viz-line'],
      pie1: palette[0],
      pie2: palette[1],
      pie3: palette[2],
      pie4: palette[3],
      pie5: palette[4],
      pie6: palette[5],
      pie7: palette[6],
      pie8: palette[7]
    }
  });
  const { svg } = await mermaid.render('aryamaDiagram' + ++nextId, trimmed);
  const doc = new DOMParser().parseFromString(svg, 'image/svg+xml');
  const root = doc.documentElement as unknown as SVGSVGElement;
  const [, , width, height] = (root.getAttribute('viewBox') || '').split(/[ ,]+/).map(Number);
  if (!(width > 0 && height > 0 && width < 50000 && height < 50000)) throw Error('Invalid dimensions');
  root.setAttribute('width', String(width));
  root.setAttribute('height', String(height));
  root.style.maxWidth = 'none';
  const blob = new Blob([new XMLSerializer().serializeToString(root)], { type: 'image/svg+xml' });
  return { url: URL.createObjectURL(blob), width, height, bg: vars['--viz-surface'] };
}

async function downloadPng({ url, width, height, bg }: RenderedDiagram): Promise<void> {
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const scale = Math.min(3, 4096 / Math.max(width, height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(width * scale);
    canvas.height = Math.ceil(height * scale);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('2D context unavailable');
    ctx.fillStyle = bg || '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve));
    if (!blob) throw new Error('Could not encode PNG');
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = 'diagram.png';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 10000);
  } catch {
    toast.error('Could not export this diagram.');
  }
}

export default function Diagram({ source, title = 'Diagram' }: DiagramProps) {
  const [themeTick, setThemeTick] = useState(0);
  const [result, setResult] = useState<DiagramResult | null>(null);
  const [code, setCode] = useState(false);
  const [open, setOpen] = useState(false);
  const [zoom, setZoom] = useState(1);

  useEffect(() => {
    const observer = new MutationObserver(() => setThemeTick((t) => t + 1));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-accent'] });
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    let disposed = false;
    let url: string | undefined;
    renderMermaid(source)
      .then((image) => {
        url = image.url;
        if (disposed) URL.revokeObjectURL(url);
        else setResult({ key: `${source}:${themeTick}`, image });
      })
      .catch(() => {
        if (!disposed) setResult({ key: `${source}:${themeTick}` });
      });
    return () => {
      disposed = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [source, themeTick]);

  const currentKey = `${source}:${themeTick}`;
  if (result?.key !== currentKey) return <div role="status" className="text-small text-muted">Drawing diagram…</div>;
  const { image } = result;
  const raw = <CodeBlock language="mermaid">{source}</CodeBlock>;
  if (!image) return <div className="my-2 text-small text-muted">Diagram unavailable. Showing source.{raw}</div>;

  const save = (
    <IconButton size="sm" label="Download PNG" onClick={() => downloadPng(image)}>
      <Download className="size-3.5" />
    </IconButton>
  );
  // Keep wide LR diagrams readable instead of squashing text to microscopic sizes.
  const readableWidth = image.width > 760 ? Math.min(image.width, Math.round(image.width * 0.82)) : undefined;

  return (
    <div className="relative min-w-0">
      <div className="mb-2.5 flex items-center justify-between gap-2">
        <span className="font-medium text-ink [overflow-wrap:anywhere]">
          {title === 'Diagram' ? null : title}
        </span>
        <div className="genui-actions">
          <IconButton size="sm" label="Show diagram source" pressed={code} onClick={() => setCode(!code)}>
            <CodeXml className="size-3.5" />
          </IconButton>
          {save}
          <IconButton size="sm" label="Expand diagram" onClick={() => setOpen(true)}>
            <Expand className="size-3.5" />
          </IconButton>
        </div>
      </div>
      {code ? (
        raw
      ) : (
        <div className="overflow-x-auto">
          <PlainButton
            aria-label="Open diagram"
            className="block w-full cursor-zoom-in"
            onClick={() => setOpen(true)}
          >
            <img
              className="mx-auto max-h-[480px] border-0! object-contain"
              style={readableWidth ? { width: `${readableWidth}px`, maxWidth: 'none' } : { maxWidth: '100%' }}
              alt={title}
              src={image.url}
            />
          </PlainButton>
        </div>
      )}
      <Modal
        open={open}
        onClose={() => {
          setOpen(false);
          setZoom(1);
        }}
        align="fullscreen"
        ariaLabel={title}
        className="flex flex-col"
      >
        <div className="flex items-center gap-1 border-b border-line p-3">
          <span className="mr-auto truncate font-medium">{title}</span>
          <IconButton label="Zoom out" disabled={zoom <= 0.5} onClick={() => setZoom(zoom - 0.25)}><Minus /></IconButton>
          <PlainButton className="shrink-0 text-small tabular-nums" aria-label="Fit diagram" onClick={() => setZoom(1)}>
            {zoom * 100}%
          </PlainButton>
          <IconButton label="Zoom in" disabled={zoom >= 4} onClick={() => setZoom(zoom + 0.25)}><Plus /></IconButton>
          {save}
          <IconButton label="Close diagram" onClick={() => { setOpen(false); setZoom(1); }}><X /></IconButton>
        </div>
        <div className="min-h-0 flex-1 overflow-auto bg-panel p-4" tabIndex={0}>
          <img
            className="mx-auto max-w-none object-contain"
            style={{ width: zoom * 100 + '%', height: zoom * 100 + '%' }}
            src={image.url}
            alt={title}
          />
        </div>
      </Modal>
    </div>
  );
}
