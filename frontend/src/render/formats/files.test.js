import { describe, expect, it } from 'vitest';
import { fileTree, langOf, parseFiles } from './files';

describe('parseFiles', () => {
  it('splits files at == markers and trims blank edges', () => {
    const m = parseFiles(`title: API\n== package.json\n{ "name": "api" }\n\n=== src/index.js ===\n\nimport x from 'y';\n### src/routes/notes.ts\nexport {};`.split('\n'));
    expect(m.title).toBe('API');
    expect(m.files.map((f) => [f.path, f.lang])).toEqual([
      ['package.json', 'json'],
      ['src/index.js', 'javascript'],
      ['src/routes/notes.ts', 'typescript']
    ]);
    expect(m.files[1].text).toBe("import x from 'y';");
  });

  it('keeps yaml `file:` keys and markdown headings inside a file', () => {
    const m = parseFiles(['== app.yml', 'file: ./data.csv', '== README.md', '## Usage', '### Setup'].map(String));
    expect(m.files.map((f) => f.path)).toEqual(['app.yml', 'README.md']);
    expect(m.files[1].text).toBe('## Usage\n### Setup');
  });

  it('warns about text before the first file and builds a tree', () => {
    expect(parseFiles(['stray', '== a.js', 'x']).warnings[0]).toMatch(/before the first file/);
    const tree = fileTree([{ path: 'src/a.js' }, { path: 'src/lib/b.js' }, { path: 'README.md' }]);
    expect(tree.map((n) => n.name)).toEqual(['src', 'README.md']);
    expect(tree[0].children.map((n) => n.name)).toEqual(['a.js', 'lib']);
    expect(langOf('Dockerfile')).toBe('docker');
  });
});
