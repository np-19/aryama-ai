import { afterEach, describe, expect, it, vi } from 'vitest';
import type { QueryClient } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { applyStreamEvent } from '../../hooks/turnEvents';
import { normalizeTool } from '../../lib/messages';
import { useChatStore } from '../../store/useChatStore';
import { useUIStore } from '../../store/useUIStore';
import { MessageItem, type ChatMessageItem } from './MessageItem';
import { StepsBlock } from './StepsBlock';
import { SourcesButton } from './SourcesButton';
import { collectSources, stepDetail, stepsDuration, stepsTitle } from '../../lib/toolBlocks';
import { REAL_WEB_RUN } from './__fixtures__/toolRun';
import type { NormalizedTool } from '../../lib/inspector';

// Tools as the frontend sees them after a history reload.
const realTools = (): NormalizedTool[] => REAL_WEB_RUN.map(normalizeTool);

const clock: NormalizedTool = {
  id: 'c',
  name: 'clock',
  engine: null,
  args: {},
  result: { time: 'x' },
  status: 'completed',
  duration_ms: 2
};

afterEach(() => useUIStore.setState({ activeTool: null }));

describe('toolBlocks helpers', () => {
  it('describes each step from its arguments', () => {
    const [search, , fetch] = realTools();
    expect(stepDetail(search)).toBe(REAL_WEB_RUN[0].args?.query);
    expect(stepDetail(fetch)).toBe('antigravity.google/blog/gemini-4-hydrogen-in-google-antigravity');
    expect(stepDetail({ name: 'execute_python_code', args: { code: '\nimport math\nprint(1)' } })).toBe(
      'import math'
    );
    expect(stepDetail({ name: 'execute_python_code', args: { discover: 'documents' } })).toBe(
      'Inspect SDK · documents'
    );
    expect(
      stepDetail({
        name: 'execute_python_code',
        args: {},
        result: { operations: ['search_web'], usage: 'import aryama' }
      })
    ).toBe('Discover workspace');
    expect(
      stepDetail({
        name: 'execute_python_code',
        args: {},
        status: 'completed',
        result: { exit_code: 0, images: [], activity: [] }
      })
    ).toBe('');
    expect(
      stepDetail({
        name: 'execute_python_code',
        args: {},
        status: 'failed',
        result: { error: 'Python workspace failed' }
      })
    ).toBe('Python workspace failed');
    expect(stepDetail({ name: 'remember_fact', args: { fact: 'Likes tea', category: 'preference' } })).toBe(
      'Likes tea'
    );
    expect(stepDetail({ name: 'unknown', args: {} })).toBe('');
  });

  it('backfills empty tool_start args when tool_end includes args', () => {
    useChatStore.getState().startTurn('run python');
    const qc = { invalidateQueries: vi.fn() } as unknown as QueryClient;
    applyStreamEvent({ type: 'tool_start', tool: 'execute_python_code', args: {} }, qc, null);
    applyStreamEvent(
      {
        type: 'tool_end',
        tool: 'execute_python_code',
        args: { code: 'print(1)' },
        result: { exit_code: 0, stdout: '1' },
        duration_ms: 42
      },
      qc,
      null
    );
    const [tool] = useChatStore.getState().currentTools;
    expect(tool.args).toEqual({ code: 'print(1)' });
    expect(tool.status).toBe('completed');
    useChatStore.getState().resetTurn();
  });

  it('describes the tool summary and sums durations', () => {
    const steps = realTools();
    const total = REAL_WEB_RUN.reduce((s, t) => s + (t.duration_ms ?? 0), 0);
    expect(stepsTitle(steps, false)).toBe('Used 5 tools');
    expect(stepsDuration(steps)).toBe(`${(total / 1000).toFixed(1)}s`);
    expect(stepsTitle(steps.slice(0, 1), false)).toBe('Searched the web');
    expect(stepsTitle(steps, true)).toBe('Working…');
    expect(stepsTitle([{ name: 'fetch_web_page', status: 'running' }], true)).toBe('Reading web page…');
  });

  it('collects unique pages, read pages first', () => {
    const pages = collectSources(realTools());
    expect(pages).toHaveLength(8);
    expect(pages.filter((p) => p.read).map((p) => p.domain)).toEqual([
      'antigravity.google',
      'antigravity.google',
      'github.com'
    ]);
    expect(pages.slice(0, 3).every((p) => p.read)).toBe(true);
    expect(pages[3]).toMatchObject({ domain: 'datacamp.com', read: false });
    // A read page uses the search snippet, not the start of the page text.
    const firstResult = REAL_WEB_RUN[0].result as Array<{ snippet: string }>;
    expect(pages[0].snippet).toBe(firstResult[0].snippet);
    expect(new Set(pages.map((p) => p.url)).size).toBe(8);
  });

  it('skips errors, direct answers, messages, failed and running tools', () => {
    const pages = collectSources([
      {
        name: 'search_web',
        status: 'completed',
        result: [
          { direct_answer: '42', engine: 'tavily' },
          { message: 'No results found for query.' },
          { error: 'Serper search failed' },
          { title: 'Only page', url: 'https://www.example.com/a/', snippet: 'Snip' },
          { title: 'Dupe', url: 'https://example.com/a#top', snippet: 'Other' },
          { title: 'Not http', url: 'ftp://example.com/x' }
        ]
      },
      { name: 'fetch_web_page', status: 'completed', result: { url: 'https://x.dev', error: 'Failed' } },
      { name: 'fetch_web_page', status: 'failed', result: { url: 'https://y.dev', content: 'z' } },
      { name: 'fetch_web_page', status: 'running', result: null }
    ]);
    expect(pages).toEqual([
      { url: 'https://www.example.com/a/', title: 'Only page', domain: 'example.com', snippet: 'Snip', read: false }
    ]);
  });

  it('marks only search hits with extracted page text as read', () => {
    const pages = collectSources([{
      name: 'search_web',
      status: 'completed',
      result: [
        { url: 'https://example.com/snippet', snippet: 'Snippet only' },
        { url: 'https://example.com/read', snippet: 'Preview', page_content: 'Extracted article text' }
      ]
    }]);
    expect(pages).toMatchObject([
      { url: 'https://example.com/read', snippet: 'Preview', read: true },
      { url: 'https://example.com/snippet', snippet: 'Snippet only', read: false }
    ]);
  });
});

describe('StepsBlock', () => {
  it('shows missing and partial evidence on completed calls', () => {
    const [search, , fetch] = realTools();
    render(<StepsBlock tools={[
      { ...search, result: [{ evidence: 'unrelated' }] },
      { ...fetch, result: { warning: 'Listing incomplete' } }
    ]} />);
    expect(screen.getByText(/No matching sources/)).toBeInTheDocument();
    expect(screen.getByText(/Partial evidence/)).toBeInTheDocument();
  });

  it('renders one line per visible tool from a real run, collapsed once done', async () => {
    const user = userEvent.setup();
    const { container } = render(<StepsBlock tools={[clock, ...realTools()]} />);
    const sec = container.querySelector('section[data-kind="steps"]');
    expect(sec?.textContent).toMatch(/Used 5 tools\d+\.\ds/);

    const list = screen.getByTestId('steps-list');
    expect(list.querySelectorAll('li')).toHaveLength(5); // clock hidden
    expect(list.dataset.fold).toBe('hidden');
    expect(list.textContent).not.toContain('Clock');
    expect(list.textContent).toContain('Web search');
    expect(list.textContent).toContain('7.2s');

    const toggle = within(screen.getByTestId('steps-toggle')).getByRole('button');
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await user.click(toggle);
    expect(list.dataset.fold).toBeUndefined();
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
  });

  it('is open, shows running action, and can be toggled while a tool runs', async () => {
    const user = userEvent.setup();
    const tools = realTools().slice(0, 2);
    tools.push({ id: 'r', name: 'fetch_web_page', engine: null, args: { url: 'https://a.dev/p' }, status: 'running', result: null, duration_ms: null });
    const { container, rerender } = render(<StepsBlock tools={tools} isStreaming />);
    expect(container.textContent).toContain('Reading web page…');
    expect(screen.getByTestId('steps-list').dataset.fold).toBeUndefined();
    const toggle = within(screen.getByTestId('steps-toggle')).getByRole('button');
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.queryByTestId('steps-status')).toBeNull(); // no "streaming" label
    expect(container.querySelector('[data-status="running"]')).toBeTruthy();

    await user.click(toggle);
    expect(screen.getByTestId('steps-list').dataset.fold).toBe('hidden');
    rerender(<StepsBlock tools={realTools()} isStreaming={false} />);
    expect(screen.getByTestId('steps-list').dataset.fold).toBe('hidden');
  });

  it('marks failed steps', () => {
    render(
      <StepsBlock
        tools={[{ id: 'f', name: 'fetch_web_page', engine: null, args: { url: 'https://a.dev' }, result: null, status: 'failed', duration_ms: 5 }]}
      />
    );
    expect(screen.getByTestId('steps-status')).toHaveTextContent('1 failed');
    expect(document.querySelector('[data-status="failed"]')).toHaveTextContent('failed');
  });

  it('opens a step in the Inspector', async () => {
    const user = userEvent.setup();
    const tools = realTools();
    render(<StepsBlock tools={tools} />);
    await user.click(screen.getAllByRole('button', { name: /completed.*Article reader/ })[0]);
    expect(useUIStore.getState().activeTool).toBe(tools[2]);
    expect(useUIStore.getState().inspectorTab).toBe('activity');
  });

  it('renders nothing when only utility tools ran', () => {
    const { container } = render(<StepsBlock tools={[clock]} />);
    expect(container.innerHTML).toBe('');
  });

  it('shows only the steps toggle', () => {
    render(<StepsBlock tools={realTools()} />);
    expect(within(screen.getByTestId('steps-toggle')).getByRole('button')).toBeInTheDocument();
    for (const name of ['Source', 'Copy', 'Expand', 'Hide']) {
      expect(screen.queryByRole('button', { name })).toBeNull();
    }
  });
});

describe('SourcesButton', () => {
  it('shows a count with site initials and opens the full list', async () => {
    const user = userEvent.setup();
    render(<SourcesButton tools={realTools()} />);
    const button = screen.getByTestId('sources-button');
    expect(button).toHaveTextContent('8 sources');
    expect(screen.queryByTestId('sources-list')).toBeNull();

    await user.click(button);
    const dialog = screen.getByRole('dialog', { name: 'Sources' });
    expect(dialog).toHaveTextContent('3 read');
    const items = within(dialog).getByTestId('sources-list').querySelectorAll('li');
    expect(items).toHaveLength(8);
    expect(items[0]).toHaveTextContent('[1]');
    expect(items[0]).toHaveTextContent('read');
    const link = within(items[0]).getByRole('link');
    const fetchResult = REAL_WEB_RUN[2].result as { url: string };
    expect(link).toHaveAttribute('href', fetchResult.url);
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', expect.stringContaining('noopener'));

    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Sources' })).toBeNull());
  });

  it('renders nothing without web results', () => {
    const { container } = render(<SourcesButton tools={[clock]} />);
    expect(container.innerHTML).toBe('');
  });
});

describe('MessageItem with tool blocks', () => {
  const message = (extra?: Partial<ChatMessageItem>): ChatMessageItem => ({
    id: 'm1',
    role: 'model',
    content: 'Here is what I found.',
    tools: realTools(),
    images: [],
    createdAt: null,
    ...extra
  });

  it('puts steps before the reply and sources in the reply footer', () => {
    const { container } = render(<MessageItem message={message()} />);
    const kinds = [...container.querySelectorAll<HTMLElement>('section[data-kind]')].map((s) => s.dataset.kind);
    expect(kinds).toEqual(['steps']);
    const html = container.innerHTML;
    expect(html.indexOf('data-testid="steps"')).toBeLessThan(html.indexOf('Here is what I found.'));
    expect(html.indexOf('data-testid="sources-button"')).toBeGreaterThan(html.indexOf('Here is what I found.'));
  });

  it('shows only steps while the reply streams', () => {
    const { container } = render(<MessageItem message={message({ isStreaming: true })} />);
    const kinds = [...container.querySelectorAll<HTMLElement>('section[data-kind]')].map((s) => s.dataset.kind);
    expect(kinds).toEqual(['steps']);
    expect(screen.queryByTestId('sources-button')).toBeNull();
  });

  it('does not render duplicate generated plot images when Markdown also embeds the same URL', () => {
    const { container } = render(
      <MessageItem
        message={message({
          tools: [],
          images: ['/media/plots/plot_123.png'],
          content: 'Here is the chart:\n\n![HNSW Recall](/media/plots/plot_123.png)'
        })}
      />
    );
    expect(container.querySelectorAll('img')).toHaveLength(1);
    expect(screen.getByAltText('Generated image 1')).toBeInTheDocument();
  });
});

describe('compaction step', () => {
  const step = (status: string): NormalizedTool => ({
    id: 'c1',
    name: 'compact_context',
    engine: null,
    status,
    args: { messages: 42 },
    result: null,
    duration_ms: 6200
  });

  it('reads "Compacting" while running and "Compacted" when done', () => {
    const { rerender } = render(<StepsBlock tools={[step('running')]} isStreaming />);
    expect(screen.getByText('Compacting conversation')).toBeInTheDocument();
    expect(screen.getByText('summarizing 42 older messages')).toBeInTheDocument();

    rerender(<StepsBlock tools={[step('completed')]} isStreaming />);
    expect(within(screen.getByTestId('steps-list')).getByText('Compacted conversation')).toBeInTheDocument();
    expect(screen.getByText('42 older messages summarized')).toBeInTheDocument();
  });
});
