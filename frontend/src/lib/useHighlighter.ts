import { useEffect, useState } from 'react';

export type HighlighterModule = typeof import('./highlight');

let loaded: HighlighterModule | null = null;

/** The highlighter (lib/highlight.ts) once it has loaded; null before, and if it can't. */
export function useHighlighter(wanted = true): HighlighterModule | null {
  const [highlighter, setHighlighter] = useState<HighlighterModule | null>(loaded);
  useEffect(() => {
    if (!wanted || highlighter) return undefined;
    let live = true;
    import('./highlight').then(
      (module) => {
        loaded = module;
        if (live) setHighlighter(module);
      },
      () => {}
    );
    return () => {
      live = false;
    };
  }, [wanted, highlighter]);
  return highlighter;
}
