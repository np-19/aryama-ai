import { memo, useMemo } from 'react';
import { useHighlighter } from '../../lib/useHighlighter';

export interface HighlightPiece {
  text: string;
  kind?: string | null;
}

/** Pieces from lib/highlight.js; the colours are the .syn-* rules in index.css. */
export const Pieces = ({ pieces }: { pieces: HighlightPiece[] }) =>
  pieces.map(({ text, kind }, i) => (kind ? <span key={i} className={`syn-${kind}`}>{text}</span> : text));

/** Code in colour, as inline content for a <pre>. Plain text until the highlighter loads. */
export const Highlighted = memo(function Highlighted({ code, lang }: { code: string; lang?: string | null }) {
  const highlighter = useHighlighter(Boolean(lang));
  const pieces = useMemo<HighlightPiece[] | null>(
    () => (lang && highlighter ? highlighter.highlight(code, lang) : null),
    [highlighter, code, lang]
  );
  return pieces ? <Pieces pieces={pieces} /> : code;
});
