import { useEffect, useState } from 'react';

let loaded = null;

/** The highlighter (lib/highlight.js) once it has loaded; null before, and if it can't. */
export function useHighlighter(wanted = true) {
  const [highlighter, setHighlighter] = useState(loaded);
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
