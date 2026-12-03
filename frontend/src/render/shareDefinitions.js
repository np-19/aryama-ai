// Markdown between blocks is rendered one segment at a time (MessageContent), so a
// reference link `[docs][1]` or footnote `[^1]` whose definition sits on the other
// side of a block would show as literal text. This gives every segment the
// definitions it uses:
//   - link reference definitions are appended to every segment that has none of
//     its own with that label (unused ones render nothing);
//   - footnote definitions go to the segments that reference them, and are taken
//     out of the others (GFM drops an unreferenced definition anyway, but this
//     keeps one definition from rendering twice).
// Segments without any definitions or references are returned unchanged.

const LINK_DEF = /^ {0,3}\[([^\]^][^\]]*)\]:[ \t]*\S.*$/;
const FOOTNOTE_DEF = /^ {0,3}\[\^([^\]]+)\]:.*$/;

const norm = (label) => label.trim().toLowerCase().replace(/\s+/g, ' ');

// Lines of a footnote definition: its first line plus indented continuation lines.
function splitFootnotes(text) {
  const lines = text.split('\n');
  const defs = [];
  const kept = [];
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(FOOTNOTE_DEF);
    if (!m) {
      kept.push(lines[i]);
      continue;
    }
    const body = [lines[i]];
    while (i + 1 < lines.length && (/^( {2,}|\t)\S/.test(lines[i + 1]) || lines[i + 1] === '')) {
      if (lines[i + 1] === '' && !/^( {2,}|\t)\S/.test(lines[i + 2] || '')) break;
      body.push(lines[++i]);
    }
    defs.push({ label: norm(m[1]), text: body.join('\n') });
  }
  return { defs, kept: kept.join('\n') };
}

export function shareDefinitions(texts) {
  if (texts.length < 2 || !texts.some((t) => t.includes(']:'))) return texts;

  const linkDefs = new Map(); // label -> line (first definition wins)
  const footnotes = new Map(); // label -> text
  const parts = texts.map((text) => {
    const { defs, kept } = splitFootnotes(text);
    defs.forEach((d) => footnotes.has(d.label) || footnotes.set(d.label, d.text));
    const own = new Set();
    kept.split('\n').forEach((line) => {
      const m = line.match(LINK_DEF);
      if (!m) return;
      const label = norm(m[1]);
      own.add(label);
      if (!linkDefs.has(label)) linkDefs.set(label, line.trim());
    });
    return { text, kept, own, hadFootnotes: defs.length > 0 };
  });
  if (!linkDefs.size && !footnotes.size) return texts;

  return parts.map(({ text, kept, own, hadFootnotes }) => {
    const extra = [];
    for (const [label, line] of linkDefs) {
      if (!own.has(label)) extra.push(line);
    }
    for (const [label, def] of footnotes) {
      const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (new RegExp(`\\[\\^${escaped}\\](?!:)`, 'i').test(kept)) extra.push(def);
    }
    if (!extra.length && !hadFootnotes) return text;
    const base = hadFootnotes ? kept.replace(/\n+$/, '') : text.replace(/\n+$/, '');
    return extra.length ? `${base}\n\n${extra.join('\n\n')}\n` : base;
  });
}
