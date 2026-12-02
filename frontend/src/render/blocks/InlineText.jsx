import { useEffect, useState } from 'react';

// Lightweight inline formatter for block text cells: renders `code`, **bold**,
// *italic*, [links](https://…) and inline LaTeX ($x$, \(x\)) without pulling
// ReactMarkdown into every table cell or timeline item.
const INLINE_RE =
  /(`[^`\n]+`|\[[^\]\n]+\]\(https:\/\/[^)\s]+\)|\*\*[^*\n]+\*\*|(?<!\*)\*[^*\n]+\*(?!\*)|\\\([^)\n]+\\\)|(?<![\\$\w])\$(?![\s$])(?:[^$\n]*?[^\s\\$])\$(?![\d$])|(?<![\\$\w])\$[^\s$\d]\$(?![\d$]))/g;
const LINK_RE = /^\[([^\]\n]+)\]\((https:\/\/[^)\s]+)\)$/;
const MATH_CHECK_RE = /\\\([^)\n]+\\\)|(?<![\\$\w])\$(?![\s$])(?:[^$\n]*?[^\s\\$])\$(?![\d$])|(?<![\\$\w])\$[^\s$\d]\$(?![\d$])/;

let katexCache = null;
let katexLoading = null;

function loadKatex() {
  katexLoading ||= Promise.all([
    import('katex'),
    import('katex/dist/katex.min.css')
  ]).then(([mod]) => {
    katexCache = mod.default || mod;
    return katexCache;
  });
  return katexLoading;
}

function useInlineKatex(needed) {
  const [katex, setKatex] = useState(katexCache);
  useEffect(() => {
    if (!needed || katex) return undefined;
    let live = true;
    loadKatex().then(
      (mod) => live && setKatex(() => mod),
      () => {}
    );
    return () => {
      live = false;
    };
  }, [needed, katex]);
  return needed ? katex || katexCache : null;
}

export const InlineText = ({ text }) => {
  const isStr = typeof text === 'string';
  const hasMathToken = isStr && (text.includes('$') || text.includes('\\(')) && MATH_CHECK_RE.test(text);
  const katex = useInlineKatex(hasMathToken);

  if (
    !isStr ||
    (!text.includes('`') &&
      !text.includes('*') &&
      !text.includes('](') &&
      !hasMathToken)
  ) {
    return text ?? '';
  }

  const parts = text.split(INLINE_RE);
  return parts.map((part, i) => {
    if (!part) return null;
    if (part.length > 2 && part.startsWith('`') && part.endsWith('`')) {
      return (
        <code
          key={i}
          className="rounded-bench border border-line bg-panel px-1 py-px font-mono text-[0.9em] text-ink"
        >
          {part.slice(1, -1)}
        </code>
      );
    }
    const link = part.startsWith('[') ? part.match(LINK_RE) : null;
    if (link) {
      return (
        <a
          key={i}
          href={link[2]}
          target="_blank"
          rel="noreferrer noopener"
          className="text-accent underline underline-offset-2 transition-colors hover:opacity-80"
        >
          {link[1]}
        </a>
      );
    }
    if (part.length > 4 && part.startsWith('**') && part.endsWith('**')) {
      return (
        <strong key={i} className="font-semibold text-ink">
          {part.slice(2, -2)}
        </strong>
      );
    }
    if (part.length > 2 && part.startsWith('*') && part.endsWith('*') && !part.startsWith('**')) {
      return (
        <em key={i} className="italic">
          {part.slice(1, -1)}
        </em>
      );
    }
    if (
      (part.startsWith('\\(') && part.endsWith('\\)')) ||
      (part.length >= 3 && part.startsWith('$') && part.endsWith('$'))
    ) {
      const tex = part.startsWith('\\(') ? part.slice(2, -2).trim() : part.slice(1, -1).trim();
      if (katex) {
        const html = katex.renderToString(tex, {
          throwOnError: false,
          strict: false,
          displayMode: false,
          output: 'htmlAndMathml'
        });
        return <span key={i} className="inline-math" dangerouslySetInnerHTML={{ __html: html }} />;
      }
      return <span key={i}>{tex}</span>;
    }
    return part;
  });
};
