import { useId, useMemo } from 'react';
import { Download } from 'lucide-react';
import { toast } from 'sonner';
import { BlockFrame } from '../BlockFrame';
import { downloadPng, downloadSvg } from '../exportImage';
import { sanitizeSvg } from '../svgSafe';

// ```svg — a drawing the model wrote, sanitized (render/svgSafe.js) and drawn
// inline so currentColor and var(--c1…c5) follow the theme and palette.
// Drawn once the fence is closed; small drawings are scaled up, big ones fit
// the column and stay under 520px tall.

export const SvgBlock = ({ model, source, streaming }) => {
  const prefix = `s${useId().replace(/[^\w-]/g, '')}`;
  const clean = useMemo(
    () => (streaming ? null : sanitizeSvg(model.code, prefix)),
    [model.code, streaming, prefix]
  );

  if (!streaming && !clean) {
    return (
      <BlockFrame
        kind="drawing"
        title={model.title}
        source={source}
        origin="model"
        error
        errorNote="Could not draw this SVG"
      />
    );
  }

  const size = clean ? { width: clean.width, height: clean.height } : null;
  const maxWidth = size ? Math.max(200, Math.min(size.width < 320 ? size.width * 2 : size.width, 1200)) : undefined;

  return (
    <BlockFrame
      kind="drawing"
      title={model.title}
      source={source}
      origin="model"
      streaming={streaming}
      empty={!clean}
      emptyText="Drawing when the SVG is complete…"
      expandable={!!clean}
      actions={
        clean
          ? [
              { id: 'svg', label: 'Download SVG', icon: <Download />, onClick: () => downloadSvg(clean.svg, size, model.title) },
              {
                id: 'png',
                label: 'Download PNG',
                icon: <Download />,
                onClick: () =>
                  downloadPng(clean.svg, { width: maxWidth, height: (maxWidth / size.width) * size.height }, model.title).catch(() =>
                    toast.error('Could not export PNG.')
                  )
              }
            ]
          : []
      }
    >
      {clean ? (
        <div className="flex justify-center py-1 text-ink">
          <div
            data-testid="drawing"
            className="w-full [&>svg]:block [&>svg]:h-auto [&>svg]:max-h-[520px] [&>svg]:w-full"
            style={{ maxWidth }}
            dangerouslySetInnerHTML={{ __html: clean.svg }}
          />
        </div>
      ) : null}
    </BlockFrame>
  );
};
