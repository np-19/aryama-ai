import { afterEach, describe, expect, it } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { normalizeTool } from '../lib/messages';
import { useUIStore } from '../store/useUIStore';
import { MessageItem } from '../components/chat/MessageItem';
import { StepsBlock } from './blocks/StepsBlock';
import { SourcesBlock } from './blocks/SourcesBlock';
import { collectSources, stepDetail, stepsTitle } from './toolBlocks';
import { REAL_WEB_RUN } from './__fixtures__/toolRun';

// Tools as the frontend sees them after a history reload.
const realTools = () => REAL_WEB_RUN.map(normalizeTool);

const clock = { id: 'c', name: 'clock', args: {}, result: { time: 'x' }, status: 'completed', duration_ms: 2 };

afterEach(() => useUIStore.setState({ activeTool: null }));

describe('toolBlocks helpers', () => {
  it('describes each step from its arguments', () => {
    const [search, , fetch] = realTools();
    expect(stepDetail(search)).toBe(REAL_WEB_RUN[0].args.query);
    expect(stepDetail(fetch)).toBe('antigravity.google/blog/gemini-4-hydrogen-in-google-antigravity');
    expect(stepDetail({ name: 'execute_python_code', args: { code: '\nimport math\nprint(1)' } })).toBe(
      'import math'
    );
    expect(stepDetail({ name: 'remember_fact', args: { fact: 'Likes tea', category: 'preference' } })).toBe(
      'Likes tea'
    );
    expect(stepDetail({ name: 'unknown', args: {} })).toBe('');
  });

  it('sums durations in the title', () => {
    const steps = realTools();
    const total = REAL_WEB_RUN.reduce((s, t) => s + t.duration_ms, 0);
    expect(stepsTitle(steps, false)).toBe(`5 steps · ${(total / 1000).toFixed(1)} s`);
    expect(stepsTitle(steps.slice(0, 1), false)).toMatch(/^1 step · /);
    expect(stepsTitle(steps, true)).toBe('working…');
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
    expect(pages[0].snippet).toBe(REAL_WEB_RUN[0].result[0].snippet);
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
});

describe('StepsBlock', () => {
  it('renders one line per visible tool from a real run, collapsed once done', async () => {
    const user = userEvent.setup();
    const { container } = render(<StepsBlock tools={[clock, ...realTools()]} />);
    const sec = container.querySelector('section.ledger-block');
    expect(sec.dataset.kind).toBe('steps');
    expect(sec.dataset.origin).toBe('app');
    expect(sec.textContent).toMatch(/5 steps · \d+\.\d s/);

    const list = screen.getByTestId('steps-list');
    expect(list.querySelectorAll('li')).toHaveLength(5); // clock hidden
    expect(list.dataset.fold).toBe('hidden');
    expect(list.textContent).not.toContain('Clock');
    expect(list.textContent).toContain('Web search');
    expect(list.textContent).toContain('7.2 s');

    // The toggle is outside the hover-only actions.
    const toggle = within(screen.getByTestId('block-toggle')).getByRole('button');
    expect(screen.getByTestId('block-toggle').closest('[data-testid="block-actions"]')).toBeNull();
    expect(toggle).toHaveTextContent('Steps');
    await user.click(toggle);
    expect(list.dataset.fold).toBeUndefined();
    expect(toggle).toHaveTextContent('Hide');
  });

  it('is open and says working… while a tool runs', () => {
    const tools = realTools().slice(0, 2);
    tools.push({ id: 'r', name: 'fetch_web_page', args: { url: 'https://a.dev/p' }, status: 'running', result: null });
    const { container } = render(<StepsBlock tools={tools} isStreaming />);
    expect(container.textContent).toContain('working…');
    expect(screen.getByTestId('steps-list').dataset.fold).toBeUndefined();
    expect(screen.queryByTestId('block-toggle')).toBeNull();
    expect(screen.queryByTestId('block-status')).toBeNull(); // no "streaming" label
    expect(container.querySelector('[data-status="running"]')).toHaveTextContent('▣');
  });

  it('marks failed steps', () => {
    render(
      <StepsBlock
        tools={[{ id: 'f', name: 'fetch_web_page', args: { url: 'https://a.dev' }, status: 'failed', duration_ms: 5 }]}
      />
    );
    expect(screen.getByTestId('block-status')).toHaveTextContent('1 failed');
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

  it('shows the tool events as its source, labelled as app-built', async () => {
    const user = userEvent.setup();
    render(<StepsBlock tools={realTools()} />);
    await user.click(screen.getByRole('button', { name: 'Source' }));
    const src = screen.getByTestId('block-source');
    expect(src).toHaveTextContent('Built by the app');
    expect(src.textContent).toContain('"event": "tool_result"');
    expect(src.textContent).toContain('"tool": "search_web"');
    expect(screen.queryByRole('button', { name: 'Copy' })).toBeNull();
  });
});

describe('SourcesBlock', () => {
  it('lists pages from a real run, 5 inline with a more toggle', async () => {
    const user = userEvent.setup();
    const { container } = render(<SourcesBlock tools={realTools()} />);
    const sec = container.querySelector('section.ledger-block');
    expect(sec.dataset.kind).toBe('sources');
    expect(sec.textContent).toContain('8 pages');
    expect(screen.getByTestId('block-status')).toHaveTextContent('3 read');

    const items = screen.getByTestId('sources-list').querySelectorAll('li');
    expect(items).toHaveLength(8);
    expect([...items].filter((li) => li.dataset.fold === 'hidden')).toHaveLength(3);
    expect(items[0]).toHaveTextContent('[1]');
    expect(items[0]).toHaveTextContent('read');
    const link = within(items[0]).getByRole('link');
    expect(link).toHaveAttribute('href', REAL_WEB_RUN[2].result.url);
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', expect.stringContaining('noopener'));

    await user.click(screen.getByRole('button', { name: '+ 3 more' }));
    expect([...items].filter((li) => li.dataset.fold === 'hidden')).toHaveLength(0);
    expect(screen.getByRole('button', { name: 'Show less' })).toBeInTheDocument();
  });

  it('source view holds only the web tool events', async () => {
    const user = userEvent.setup();
    render(<SourcesBlock tools={[clock, ...realTools()]} />);
    await user.click(screen.getByRole('button', { name: 'Source' }));
    const text = screen.getByTestId('block-source').textContent;
    expect(text).toContain('Built by the app');
    expect(text).toContain('"tool": "fetch_web_page"');
    expect(text).not.toContain('"tool": "clock"');
  });

  it('renders nothing without web results', () => {
    const { container } = render(<SourcesBlock tools={[clock]} />);
    expect(container.innerHTML).toBe('');
  });
});

describe('MessageItem with tool blocks', () => {
  const message = (extra) => ({
    id: 'm1',
    role: 'model',
    content: 'Here is what I found.',
    tools: realTools(),
    createdAt: null,
    ...extra
  });

  it('puts steps before the reply and sources after it', () => {
    const { container } = render(<MessageItem message={message()} />);
    const kinds = [...container.querySelectorAll('section.ledger-block')].map((s) => s.dataset.kind);
    expect(kinds).toEqual(['steps', 'sources']);
    const html = container.innerHTML;
    expect(html.indexOf('data-kind="steps"')).toBeLessThan(html.indexOf('Here is what I found.'));
    expect(html.indexOf('Here is what I found.')).toBeLessThan(html.indexOf('data-kind="sources"'));
  });

  it('holds sources back while the reply streams', () => {
    const { container } = render(<MessageItem message={message({ isStreaming: true })} />);
    const kinds = [...container.querySelectorAll('section.ledger-block')].map((s) => s.dataset.kind);
    expect(kinds).toEqual(['steps']);
  });
});
