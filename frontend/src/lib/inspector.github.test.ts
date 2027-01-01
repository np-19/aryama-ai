import { expect, it } from 'vitest';
import { extractTurnSources } from './inspector';

it('shows repo_grep and legacy github_search_code hits with their original commit and line in the inspector', () => {
  const url = 'https://github.com/org/app/blob/abc/src/app.ts#L23';
  for (const name of ['repo_grep', 'github_search_code']) {
    const sources = extractTurnSources({
      tools: [{
        id: 'search', name, args: { query: 'start' },
        status: 'completed', duration_ms: 10, engine: null,
        result: { repo: 'org/app', matches: [null, { path: 'src/app.ts', line: 23, text: 'start()', url }] }
      }]
    });
    expect(sources).toMatchObject([{
      title: 'src/app.ts', subtitle: 'org/app · L23', content: 'start()', badge: 'GITHUB', url
    }]);
  }
});
