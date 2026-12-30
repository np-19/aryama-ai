import { useEffect, useState } from 'react';

// Math in markdown replies. remark-math runs with single-dollar math off, and
// prepareMath rewrites the forms models write into the ones it reads:
//   \( x \)  and  $x$   → $$x$$         inline math
//   \[ x \]             → $$ on own lines display math
//   $$ x $$ alone on a line → display math too (remark-math reads it as inline)
// A single `$x$` counts as math only by pandoc's rule: no space after the
// opening $, none before the closing $, and no digit right after it, so
// "costs $5 and $10" stays text. Code spans and code fences are left alone.
// KaTeX and its CSS load on the first reply that has math.

const CODE = /(```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)|`[^`\n]*`)/;
const SINGLE = /(^|[^\\$\w])\$(?![\s$])([^$\n]*?[^\s\\$])\$(?![\d$])/g;

// A line holding nothing but one $$…$$ formula.
const LONE_DISPLAY = /^[ \t]*\$\$((?:[^$\n]|\$(?!\$))+?)\$\$[ \t]*$/gm;

function rewrite(text: string): string {
  return text
    .replace(LONE_DISPLAY, (_, m: string) => `\n$$\n${m.trim()}\n$$\n`)
    .replace(/\\\[([\s\S]+?)\\\]/g, (_, m: string) => `\n$$\n${m.trim()}\n$$\n`)
    .replace(/\\\(([\s\S]+?)\\\)/g, (_, m: string) => `$$${m.trim()}$$`)
    .replace(SINGLE, (_, pre: string, m: string) => `${pre}$$${m}$$`);
}

export function prepareMath(text: string): string;
export function prepareMath<T>(text: T): T;
export function prepareMath(text: unknown): unknown {
  if (typeof text !== 'string') return text;
  return text
    .split(CODE)
    .map((part, i) => (i % 2 ? part : rewrite(part)))
    .join('');
}

const HAS_MATH = /\$\$|\\\(|\\\[|(^|[^\\$\w])\$(?![\s$])([^$\n]*?[^\s\\$])\$(?![\d$])/;
export const hasMath = (text: unknown): boolean => typeof text === 'string' && HAS_MATH.test(text);

export interface MathPlugins {
  remark: [typeof import('remark-math').default, { singleDollarTextMath: boolean }];
  rehype: [
    typeof import('rehype-katex').default,
    { throwOnError: boolean; strict: boolean; output: string }
  ];
}

let plugins: MathPlugins | null = null;
let loading: Promise<MathPlugins> | null = null;

export function loadMath(): Promise<MathPlugins> {
  loading ||= Promise.all([
    import('remark-math'),
    import('rehype-katex'),
    import('katex/dist/katex.min.css'),
  ]).then(([remarkMath, rehypeKatex]) => {
    plugins = {
      remark: [remarkMath.default, { singleDollarTextMath: false }],
      rehype: [rehypeKatex.default, { throwOnError: false, strict: false, output: 'htmlAndMathml' }],
    };
    return plugins;
  });
  return loading;
}

// The remark/rehype plugin pair once loaded, else null (text renders plain until then).
export function useMathPlugins(needed: boolean): MathPlugins | null {
  const [loaded, setLoaded] = useState<MathPlugins | null>(plugins);
  useEffect(() => {
    if (!needed || loaded) return undefined;
    let live = true;
    loadMath().then((p) => {
      if (live) setLoaded(p);
    }, () => {});
    return () => {
      live = false;
    };
  }, [needed, loaded]);
  return needed ? loaded || plugins : null;
}
