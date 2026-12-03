// ```files — several source files in one block (a scaffold, a small project).
//
//   title: Express API
//   == package.json
//   { "name": "api" }
//   == src/index.js
//   import express from 'express';
//
// A file starts at `== path` (also `=== path ===`, or `### path` when the path
// has a dot or a slash). `File: path` is not a marker: YAML uses `file:` keys.
// Text before the first file is left out with a warning.
// → {title, files: [{path, lang, text}], warnings}

const MARKER = /^\s*(?:={2,}\s*(\S.*?)\s*=*|#{3}\s+(\S+\.\w+|\S+\/\S*))\s*$/;

const LANG = {
  js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'jsx', ts: 'typescript', tsx: 'tsx',
  py: 'python', json: 'json', css: 'css', md: 'markdown', sql: 'sql', sh: 'bash', bash: 'bash',
  yml: 'yaml', yaml: 'yaml', html: 'markup', xml: 'markup', toml: 'toml', go: 'go', rs: 'rust',
  java: 'java', rb: 'ruby', php: 'php', c: 'c', h: 'c', cpp: 'cpp', cs: 'csharp', swift: 'swift',
  kt: 'kotlin', env: 'bash', dockerfile: 'docker'
};

export function langOf(path) {
  const name = String(path || '').split('/').pop().toLowerCase();
  if (name === 'dockerfile') return 'docker';
  if (name === 'makefile') return 'makefile';
  const ext = name.includes('.') ? name.split('.').pop() : '';
  return LANG[ext] || 'text';
}

const trimBlank = (lines) => {
  let start = 0;
  let end = lines.length;
  while (start < end && !lines[start].trim()) start++;
  while (end > start && !lines[end - 1].trim()) end--;
  return lines.slice(start, end);
};

export function parseFiles(lines = []) {
  const warnings = [];
  let title;
  const files = [];
  let current = null;
  let stray = 0;
  for (const raw of lines) {
    const line = String(raw ?? '').replace(/\r$/, '');
    if (!files.length && !current && /^title\s*:/i.test(line)) {
      title = line.replace(/^title\s*:/i, '').trim();
      continue;
    }
    const m = line.match(MARKER);
    const path = m ? (m[1] || m[2] || '').replace(/^`|`$/g, '').trim() : '';
    if (path && !/\s{2,}/.test(path)) {
      current = { path, lang: langOf(path), lines: [] };
      files.push(current);
      continue;
    }
    if (current) current.lines.push(line);
    else if (line.trim()) stray++;
  }
  if (stray) warnings.push(`${stray} line(s) before the first file were left out`);
  if (!files.length) warnings.push('no files: start each with "== path"');
  return {
    title,
    files: files.map(({ path, lang, lines: body }) => ({ path, lang, text: trimBlank(body).join('\n') })),
    warnings
  };
}

// Paths → a tree for the side list: [{name, path, dir: true, children} | {name, path, index}].
export function fileTree(files = []) {
  const root = { children: [] };
  files.forEach((f, index) => {
    const parts = f.path.split('/').filter(Boolean);
    let node = root;
    parts.forEach((part, i) => {
      if (i === parts.length - 1) {
        node.children.push({ name: part, path: f.path, index });
        return;
      }
      const dirPath = parts.slice(0, i + 1).join('/');
      let dir = node.children.find((c) => c.dir && c.path === dirPath);
      if (!dir) {
        dir = { name: part, path: dirPath, dir: true, children: [] };
        node.children.push(dir);
      }
      node = dir;
    });
  });
  return root.children;
}
