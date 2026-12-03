// ```diff — a unified diff (git diff or hand-written +/- lines). A ```diff fence
// with no added or removed line stays a plain code block (looksLikeDiff).
//
//   title: Fix the login redirect        optional header line
//   --- a/src/auth.js                    file headers (several files allowed)
//   +++ b/src/auth.js
//   @@ -10,6 +10,7 @@ function login()   hunks; without one, lines count from 1
//    unchanged
//   -removed
//   +added
//
// → {title, files: [{path, oldPath, added, removed, hunks: [{header, lines: [line]}]}],
//    added, removed, warnings}
//   line = {t: 'add' | 'del' | 'ctx' | 'note', text, a?: old line no, b?: new line no}

const CHANGE = /^[+-](?![+-]{2}\s)/;
const HUNK = /^@@\s*-(\d+)(?:,(\d+))?\s+\+(\d+)(?:,(\d+))?\s*@@\s?(.*)$/;
const META = /^(index\s|new file mode|deleted file mode|old mode|new mode|similarity index|rename (from|to)|copy (from|to)|Binary files)/;

export const looksLikeDiff = (lines = []) =>
  lines.some((l) => /^@@/.test(l) || (CHANGE.test(l) && !/^[+-]{3}\s/.test(l)));

const cleanPath = (p) => {
  const s = String(p || '').trim().split('\t')[0];
  if (s === '/dev/null') return '';
  return s.replace(/^[ab]\//, '');
};

export function parseDiff(lines = []) {
  const warnings = [];
  let title;
  const files = [];
  let file = null;
  let hunk = null;
  let a = 1;
  let b = 1;

  const newFile = (path = '', oldPath = '') => {
    file = { path, oldPath, added: 0, removed: 0, hunks: [] };
    files.push(file);
    hunk = null;
  };
  const ensureHunk = () => {
    if (!file) newFile();
    if (!hunk) {
      hunk = { header: '', lines: [] };
      file.hunks.push(hunk);
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const line = String(lines[i] ?? '').replace(/\r$/, '');
    if (i === 0 && /^title\s*:/i.test(line)) {
      title = line.replace(/^title\s*:/i, '').trim();
      continue;
    }
    const git = line.match(/^diff --git a\/(\S+) b\/(\S+)/);
    if (git) {
      newFile(git[2], git[1]);
      continue;
    }
    if (/^---\s/.test(line) && /^\+\+\+\s/.test(lines[i + 1] || '')) {
      const oldPath = cleanPath(line.slice(4));
      const path = cleanPath(String(lines[i + 1]).slice(4)) || oldPath;
      if (!file || file.hunks.length) newFile(path, oldPath);
      else Object.assign(file, { path: file.path || path, oldPath: file.oldPath || oldPath });
      i++;
      continue;
    }
    // A `--- path` with nothing after it yet is a header still streaming, not a removal.
    if (/^---\s+\S/.test(line) && i === lines.length - 1) continue;
    if (file && !hunk && META.test(line)) continue;
    const h = line.match(HUNK);
    if (h) {
      if (!file) newFile();
      a = Number(h[1]);
      b = Number(h[3]);
      hunk = { header: line, context: h[5] || '', lines: [] };
      file.hunks.push(hunk);
      continue;
    }
    ensureHunk();
    if (line.startsWith('\\')) {
      hunk.lines.push({ t: 'note', text: line.slice(1).trim() });
    } else if (line.startsWith('+')) {
      hunk.lines.push({ t: 'add', text: line.slice(1), b: b++ });
      file.added++;
    } else if (line.startsWith('-')) {
      hunk.lines.push({ t: 'del', text: line.slice(1), a: a++ });
      file.removed++;
    } else {
      // A context line; small models often drop its leading space.
      hunk.lines.push({ t: 'ctx', text: line.startsWith(' ') ? line.slice(1) : line, a: a++, b: b++ });
    }
  }

  // Trailing blank context lines are an artefact of the fence, not the diff.
  for (const f of files) {
    const last = f.hunks.at(-1);
    while (last?.lines.length && last.lines.at(-1).t === 'ctx' && !last.lines.at(-1).text.trim()) last.lines.pop();
  }
  const kept = files.filter((f) => f.hunks.some((hk) => hk.lines.length));
  if (!kept.some((f) => f.added || f.removed)) warnings.push('no added or removed lines');
  return {
    title,
    files: kept,
    added: kept.reduce((n, f) => n + f.added, 0),
    removed: kept.reduce((n, f) => n + f.removed, 0),
    warnings
  };
}

// Side-by-side rows for one hunk: a run of removed lines pairs with the run of
// added lines after it; context lines sit on both sides.
export function splitRows(hunk) {
  const rows = [];
  const lines = hunk.lines;
  for (let i = 0; i < lines.length; ) {
    const l = lines[i];
    if (l.t === 'ctx' || l.t === 'note') {
      rows.push({ left: l, right: l });
      i++;
      continue;
    }
    const dels = [];
    const adds = [];
    while (i < lines.length && lines[i].t === 'del') dels.push(lines[i++]);
    while (i < lines.length && lines[i].t === 'add') adds.push(lines[i++]);
    for (let k = 0; k < Math.max(dels.length, adds.length); k++) {
      rows.push({ left: dels[k] || null, right: adds[k] || null });
    }
  }
  return rows;
}

// The diff back as patch text, for the PATCH download.
export function diffToPatch(model) {
  const out = [];
  for (const f of model.files || []) {
    if (f.path || f.oldPath) {
      out.push(`--- ${f.oldPath ? `a/${f.oldPath}` : '/dev/null'}`);
      out.push(`+++ ${f.path ? `b/${f.path}` : '/dev/null'}`);
    }
    for (const h of f.hunks) {
      if (h.header) out.push(h.header);
      for (const l of h.lines) {
        out.push(l.t === 'add' ? `+${l.text}` : l.t === 'del' ? `-${l.text}` : l.t === 'note' ? `\\ ${l.text}` : ` ${l.text}`);
      }
    }
  }
  return `${out.join('\n')}\n`;
}
