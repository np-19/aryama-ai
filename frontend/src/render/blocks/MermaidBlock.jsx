import { useEffect, useState } from 'react';
import { BlockFrame } from '../BlockFrame';
import { renderMermaid } from '../mermaid';
import { useThemeKey } from '../theme';

// ```mermaid — drawn by Mermaid (loaded on the first diagram), themed with the
// Ledger tokens: warm monochrome surfaces, the block palette for accents, IBM
// Plex. Redrawn when the theme or palette changes. Labels are SVG text (no
// foreignObject). securityLevel 'strict' keeps clicks and
// HTML labels out.

const firstLine = (err) =>
  String(err?.message || err || 'unknown error')
    .split('\n')
    .map((l) => l.trim())
    .find(Boolean)
    ?.slice(0, 160);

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
    >
      {svg ? (
        <div
          data-testid="diagram"
          className="mermaid-view min-w-0 py-1 [&>svg]:mx-auto [&>svg]:block [&>svg]:h-auto [&>svg]:max-w-full"
          dangerouslySetInnerHTML={{ __html: svg }}
        />
      ) : (
        <p className="py-2 font-mono text-block text-note">Drawing…</p>
      )}
    </BlockFrame>
  );
};
