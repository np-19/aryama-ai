import { describe, expect, it } from 'vitest';
import { diffToPatch, looksLikeDiff, parseDiff, splitRows } from './diff';

const GIT = `title: Fix redirect
diff --git a/src/auth.js b/src/auth.js
index 1a2b..3c4d 100644
--- a/src/auth.js
+++ b/src/auth.js
@@ -10,4 +10,5 @@ export function login() {
   const user = await check();
-  redirect('/');
+  const next = params.get('next') || '/';
+  redirect(next);
   return user;
--- a/README.md
+++ b/README.md
@@ -1,2 +1,2 @@
-# App
+# Notes app
 Intro`.split('\n');

describe('parseDiff', () => {
  it('reads files, hunks, counts and line numbers', () => {
    const m = parseDiff(GIT);
    expect(m.title).toBe('Fix redirect');
    expect(m.files.map((f) => [f.path, f.added, f.removed])).toEqual([
      ['src/auth.js', 2, 1],
      ['README.md', 1, 1]
    ]);
    const lines = m.files[0].hunks[0].lines;
    expect(lines[0]).toMatchObject({ t: 'ctx', a: 10, b: 10 });
    expect(lines[1]).toMatchObject({ t: 'del', a: 11 });
    expect(lines[2]).toMatchObject({ t: 'add', b: 11 });
    expect(lines[4]).toMatchObject({ t: 'ctx', a: 12, b: 13 });
  });

  it('accepts bare +/- lines and context without a leading space', () => {
    const m = parseDiff(['const a = 1;', '-const b = 2;', '+const b = 3;']);
    expect(m.files).toHaveLength(1);
    expect(m.files[0].hunks[0].lines.map((l) => l.t)).toEqual(['ctx', 'del', 'add']);
  });

  it('pairs removed and added runs side by side', () => {
    const rows = splitRows(parseDiff(GIT).files[0].hunks[0]);
    expect(rows.map((r) => [r.left?.t ?? null, r.right?.t ?? null])).toEqual([
      ['ctx', 'ctx'],
      ['del', 'add'],
      [null, 'add'],
      ['ctx', 'ctx']
    ]);
  });

  it('tells a diff from code in a diff fence, and writes a patch back', () => {
    expect(looksLikeDiff(['just text', 'more'])).toBe(false);
    expect(looksLikeDiff(['--- a/x', '+++ b/x'])).toBe(false);
    expect(looksLikeDiff([' ctx', '+add'])).toBe(true);
    const patch = diffToPatch(parseDiff(GIT));
    expect(patch).toContain('--- a/src/auth.js\n+++ b/src/auth.js\n@@ -10,4 +10,5 @@');
    expect(patch).toContain("+  redirect(next);");
  });
});
