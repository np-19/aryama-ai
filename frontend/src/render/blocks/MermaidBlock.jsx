import { useEffect, useState } from 'react';
import { Download } from 'lucide-react';
import { toast } from 'sonner';
import { BlockFrame } from '../BlockFrame';
import { useBlockExpanded } from '../blockContext';
import { downloadPng, downloadSvg } from '../exportImage';
import { renderMermaid, svgSize } from '../mermaid';
import { useThemeKey } from '../theme';
import { Button } from '../../components/ui/Button';

// ```mermaid — drawn by Mermaid (loaded on the first diagram), themed with the
// Ledger tokens: warm monochrome surfaces, the block palette for accents, IBM
// Plex. Redrawn when the theme or palette changes. Labels are SVG text (no
// foreignObject) so PNG export works. securityLevel 'strict' keeps clicks and
// HTML labels out.

const firstLine = (err) =>
  String(err?.message || err || 'unknown error')
    .split('\n')
    .map((l) => l.trim())
    .find(Boolean)
    ?.slice(0, 160);

const MermaidCanvas = ({ svg, size, shown }) => {
  const expanded = useBlockExpanded();
  const [zoom, setZoom] = useState(1);

  if (!expanded) {
    return (
      <div
        data-testid="diagram"
        className="mermaid-view flex justify-center-safe overflow-x-auto py-1 [&_svg]:h-auto [&_svg]:max-w-full"
        dangerouslySetInnerHTML={{ __html: shown }}
      />
    );
  }

  const zoomedWidth = Math.round((size?.width || 800) * zoom);
  const zoomedSvg = svg.replace(/^<svg\b([^>]*?)(?:\sstyle="([^"]*)")?/, (_m, attrs, style = '') => {
    const cleanStyle = style.replace(/max-width\s*:[^;]+;?/gi, '');
    return `<svg${attrs} style="${cleanStyle};width:${zoomedWidth}px;min-width:${zoomedWidth}px;max-width:none"`;
  });

  return (
    <div className="min-w-0">
      <div className="mb-2 flex items-center justify-end gap-1 font-mono text-caption text-muted">
        <Button
          variant="ghost"
          size="mini"
          mono
          onClick={() => setZoom((z) => Math.max(0.5, Number((z - 0.25).toFixed(2))))}
          aria-label="Zoom out"
        >
          −
        </Button>
        <Button
          variant="ghost"
          size="mini"
          mono
          onClick={() => setZoom(1)}
          aria-label="Reset zoom"
        >
          {Math.round(zoom * 100)}%
        </Button>
        <Button
          variant="ghost"
          size="mini"
          mono
          onClick={() => setZoom((z) => Math.min(2.5, Number((z + 0.25).toFixed(2))))}
          aria-label="Zoom in"
        >
          +
        </Button>
      </div>
      <div
        data-testid="diagram"
        className="mermaid-view flex max-h-[75vh] justify-center-safe overflow-auto py-2 [&_svg]:h-auto"
        dangerouslySetInnerHTML={{ __html: zoomedSvg }}
      />
    </div>
  );
};

export const MermaidBlock = ({ model, source, streaming }) => {
  const themeKey = useThemeKey();
  const code = model.code || '';
  const key = `${themeKey}\n${code}`;
  const ready = !streaming && !!code;
  // {key, svg} or {key, error}; the last good drawing stays up while a redraw runs.
  const [result, setResult] = useState(null);

  useEffect(() => {
    if (!ready) return undefined;
    let live = true;
    renderMermaid(code).then(
      (svg) => live && setResult({ key, code, svg }),
      (err) => live && setResult({ key, code, error: firstLine(err) })
    );
    return () => {
      live = false;
    };
  }, [ready, code, key]);

  const current = result?.code === code ? result : null;
  const svg = current?.svg;
  const failed = current?.key === key && current.error;

  if (failed) {
    return (
      <BlockFrame
        kind="diagram"
        title={model.title}
        source={source}
        origin="model"
        error
        errorNote={`Could not draw this diagram: ${current.error}`}
      />
    );
  }

  const size = svg ? svgSize(svg) : null;
  // Wide diagrams scroll sideways rather than shrink below 85% (text stays readable).
  const shown = svg
    ? svg.replace(/^<svg\b([^>]*?)\sstyle="([^"]*)"/, (m, attrs, style) =>
        `<svg${attrs} style="${style};min-width:${Math.round(size.width * 0.85)}px"`)
    : null;
  return (
    <BlockFrame
      kind="diagram"
      title={model.title}
      status={model.diagram}
      source={source}
      origin="model"
      streaming={streaming}
      empty={!svg}
      emptyText={streaming ? 'Drawing when the diagram is complete…' : 'Drawing…'}
      expandable={!!svg}
      actions={
        svg
          ? [
              { id: 'svg', label: 'Download SVG', icon: <Download />, onClick: () => downloadSvg(svg, size, model.title) },
              {
                id: 'png',
                label: 'Download PNG',
                icon: <Download />,
                onClick: () =>
                  downloadPng(svg, size, model.title).catch(() => toast.error('Could not export PNG.'))
              }
            ]
          : []
      }
    >
      {svg ? (
        <MermaidCanvas svg={svg} size={size} shown={shown} />
      ) : (
        <p className="py-2 font-mono text-block text-note">Drawing…</p>
      )}
    </BlockFrame>
  );
};
