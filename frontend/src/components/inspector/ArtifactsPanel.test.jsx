import { describe, expect, it } from 'vitest';
import { extractTurnArtifacts } from '../../lib/inspector';
import { CHART, COMPARE } from '../../render/__fixtures__/samples';

describe('extractTurnArtifacts with rich visual blocks', () => {
  it('indexes closed chart, compare, and app fences alongside plots and code outputs', () => {
    const modelContent = `Summary.\n\n${CHART}\n\n${COMPARE}\n\n\`\`\`app\ntitle: Mini Calc\n<p>1+1</p>\n\`\`\``;
    const artifacts = extractTurnArtifacts({
      modelContent,
      turnNumber: 2,
      turnId: 't2'
    });

    expect(artifacts).toHaveLength(3);
    expect(artifacts.map((a) => [a.kind, a.badge, a.title])).toEqual([
      ['rich_block', 'CHART', 'p95 latency by concurrent users'],
      ['rich_block', 'COMPARE', 'Database for a notes app with semantic search'],
      ['rich_block', 'APP', 'Mini Calc']
    ]);
    expect(artifacts[0].fenceContent).toContain('```chart line');
  });

  it('ignores unclosed rich blocks while still streaming', () => {
    const partial = '```chart bar\ntitle: Live\nx, y\nA, 1';
    const artifacts = extractTurnArtifacts({
      modelContent: partial,
      turnNumber: 1,
      turnId: 'live',
      isLive: true
    });
    expect(artifacts).toHaveLength(0);
  });

  it('waits for a completed app closing line on live and interrupted replies', () => {
    const app = '```app\n<p>Partial</p>\n```';
    expect(extractTurnArtifacts({ modelContent: app, isLive: true })).toHaveLength(0);
    expect(extractTurnArtifacts({ modelContent: app, isInterrupted: true })).toHaveLength(0);
    expect(extractTurnArtifacts({ modelContent: `${app}\n`, isInterrupted: true })).toHaveLength(1);
    expect(extractTurnArtifacts({ modelContent: app })).toHaveLength(1);
  });
});
