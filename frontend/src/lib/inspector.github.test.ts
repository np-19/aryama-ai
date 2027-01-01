import { expect, it } from 'vitest';
import { extractTurnSources } from './inspector';

it('shows repo_grep and legacy github_search_code hits with their original commit and line in the inspector', () => {
  const url = 'https://github.com/org/app/blob/abc/src/app.ts#L23';
  for (const name of ['repo_grep', 'github_search_code']) {
    const sources = extractTurnSources({
      tools: [{
        id: 'search', name, args: { query: 'start' },
        status: 'completed', duration_ms: 10, engine: null,
        result: { repo: 'org/app', commit: 'abc1234def', matches: [null, { path: 'src/app.ts', line: 23, text: 'start()', url }] }
      }]
    });
    expect(sources).toMatchObject([{
      title: 'src/app.ts', subtitle: 'org/app · L23', content: 'start()', badge: 'GITHUB', url, status: 'Verified at abc1234'
    }]);
  }
});

it('preserves percent-encoded special paths and exact commit line ranges, and drops unverified hits', () => {
  const encodedUrl = 'https://github.com/org/app/blob/deadbeef/docs/c%23guide%20v1.md#L12';
  const readUrl = 'https://github.com/org/app/blob/deadbeef/src/app.ts#L2-L5';
  const sources = extractTurnSources({
    tools: [
      {
        id: 'g1',
        name: 'repo_grep',
        args: { query: 'guide' },
        status: 'completed',
        duration_ms: 5,
        engine: null,
        result: {
          repo: 'org/app',
          commit: 'deadbeef',
          matches: [
            { path: 'docs/c#guide v1.md', line: 12, text: '# Guide', url: encodedUrl, verified: true },
            { path: 'docs/stale.md', line: 1, text: 'stale', verified: false },
            { path: 'docs/no-url.md', line: 4, text: 'ok', url: 'javascript:alert(1)' }
          ]
        }
      },
      {
        id: 'r1',
        name: 'repo_read_file',
        args: { path: 'src/app.ts' },
        status: 'completed',
        duration_ms: 5,
        engine: null,
        result: {
          repo: 'org/app',
          commit: 'deadbeef',
          path: 'src/app.ts',
          start_line: 2,
          end_line: 5,
          url: readUrl,
          content: '2: const x = 1;'
        }
      }
    ]
  });

  expect(sources).toHaveLength(3);
  expect(sources[0]).toMatchObject({ title: 'docs/c#guide v1.md', url: encodedUrl, subtitle: 'org/app · L12' });
  expect(sources[1]).toMatchObject({ title: 'docs/no-url.md', url: undefined, subtitle: 'org/app · L4' });
  expect(sources[2]).toMatchObject({ title: 'src/app.ts', url: readUrl, subtitle: 'org/app · L2–L5', status: 'Verified at deadbee' });
});
