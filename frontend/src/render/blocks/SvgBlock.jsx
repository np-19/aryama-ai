import { useId, useMemo } from 'react';
import { BlockFrame } from '../BlockFrame';
import { sanitizeSvg } from '../svgSafe';

// ```svg — a drawing the model wrote, sanitized (render/svgSafe.js) and drawn
// inline so currentColor and var(--c1…c5) follow the theme and palette.
// Drawn once the fence is closed.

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

  const width = clean?.width;
  const maxWidth = clean ? Math.max(200, Math.min(width < 320 ? width * 2 : width, 1200)) : undefined;

  return (
    <BlockFrame
      kind="drawing"
      title={model.title}
      source={source}
      origin="model"
      streaming={streaming}
      empty={!clean}
      emptyText="Drawing when the SVG is complete…"
    >
      {clean ? (
        <div
          data-testid="drawing"
          className="mx-auto w-full py-1 text-ink [&>svg]:block [&>svg]:h-auto [&>svg]:w-full"
          style={{ maxWidth }}
          dangerouslySetInnerHTML={{ __html: clean.svg }}
        />
      ) : null}
    </BlockFrame>
  );
};
