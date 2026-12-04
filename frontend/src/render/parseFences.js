// Split a (possibly still streaming) reply into markdown and fenced-block segments.
//
//   splitFences(text) → [{t:'md', text} | {t:'block', lang, arg, lines, closed}]
//
// Every fenced block is split out, not only the rich-block languages: the renderer
// decides what to do with `python`, `''` (no language) and so on. Fences follow
// CommonMark closely enough for chat replies: ``` or ~~~ (3 or more), up to 3 spaces
// of indent, a closing fence of the same character at least as long as the opener.
// A backtick info string can't contain backticks, so "```x``` inline" is not a fence.
//
// Streaming: an unclosed fence gives `closed:false` (its last line may be partial;
// parseBlock ignores it). A last line that is only the start of a fence opener
// ("``", "```cha", "```chart") is held back instead of being shown as text.

const OPENER = /^( {0,3})(`{3,}|~{3,})\s*(.*)$/;
const CLOSER = /^ {0,3}(`{3,}|~{3,})\s*$/;
// A trailing line that might still grow into a fence opener.
const PARTIAL_OPENER = /^ {0,3}(`{1,}|~{1,})[^\s`]*$/;

export const requiresCompleteFence = (lang) => lang === 'app' || lang === 'diagram';

function parseOpener(line) {
  const m = line.match(OPENER);
  if (!m) return null;
  const [, indent, fence, info] = m;
  if (fence[0] === '`' && info.includes('`')) return null;
  const sp = info.search(/\s/);
  const lang = (sp === -1 ? info : info.slice(0, sp)).toLowerCase();
  const arg = sp === -1 ? '' : info.slice(sp).trim();
  return { indent: indent.length, char: fence[0], size: fence.length, lang, arg };
}

function isCloser(line, open) {
  const m = line.match(CLOSER);
  return !!m && m[1][0] === open.char && m[1].length >= open.size;
}

// Remove up to `n` leading spaces (the opener's indent), as CommonMark does.
function dedent(line, n) {
  let i = 0;
  while (i < n && line[i] === ' ') i++;
  return line.slice(i);
}

export function splitFences(text, { allowTrailingCloser = true } = {}) {
  const src = String(text ?? '');
  const lines = src.split(/\r?\n/);
  const endsWithNewline = /\n$/.test(src);
  // While streaming, a lone "\r" can arrive before its "\n".
  if (lines.length) lines[lines.length - 1] = lines[lines.length - 1].replace(/\r$/, '');

  const out = [];
  let buf = [];
  let open = null;
  let blk = null;

  const flushMd = () => {
    if (buf.length) {
      const md = buf.join('\n');
      if (md.trim()) out.push({ t: 'md', text: md });
      buf = [];
    }
  };

  lines.forEach((line, i) => {
    const isLast = i === lines.length - 1;
    if (!blk) {
      // The last line has no newline yet: it may be an opener that is still arriving.
      if (isLast && !endsWithNewline && PARTIAL_OPENER.test(line)) return;
      const o = parseOpener(line);
      if (o) {
        flushMd();
        open = o;
        blk = { t: 'block', lang: o.lang, arg: o.arg, lines: [], closed: false };
      } else {
        buf.push(line);
      }
    } else if (
      isCloser(line, open) &&
      (allowTrailingCloser || !requiresCompleteFence(blk.lang) || !isLast || endsWithNewline)
    ) {
      blk.closed = true;
      out.push(blk);
      blk = null;
      open = null;
    } else {
      blk.lines.push(dedent(line, open.indent));
    }
  });

  // An unclosed block keeps its last line even when it is the empty tail of "a\n":
  // parseBlock drops the last line of an unclosed block, and dropping "" is harmless.
  if (blk) out.push(blk);
  flushMd();
  return out;
}
