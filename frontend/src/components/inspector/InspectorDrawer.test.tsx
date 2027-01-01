import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { InspectorDrawer } from '../layout/InspectorDrawer';
import { useUIStore } from '../../store/useUIStore';
import { useChatStore } from '../../store/useChatStore';

const SESSION_QUERY = {
  isLoading: false,
  data: {
    session: { title: 'pgvector review' },
    messages: [
      { id: 'u1', role: 'user', content: 'Check constraints', created_at: '2026-12-15T10:00:00Z' },
      {
        id: 'm1',
        role: 'model',
        content: 'Latency target is 40ms.',
        metadata: {
          model: 'gemini-2.5-pro',
          tools: [
            {
              id: 't1-rag',
              name: 'search_knowledge_base',
              status: 'completed',
              duration_ms: 140,
              args: { query: 'latency' },
              result: [{ document: 'spec.pdf', page: 2, content: 'Target < 40ms p95.' }]
            }
          ],
          usage: {
            input_tokens: 4000,
            output_tokens: 400,
            cached_tokens: 0,
            total_tokens: 4400,
            context_tokens: 4400,
            context_window: 128000,
            llm_calls: 1
          }
        }
      },
      { id: 'u2', role: 'user', content: 'Compare pgvector and Qdrant', created_at: '2026-12-15T10:05:00Z' },
      {
        id: 'm2',
        role: 'model',
        content: 'pgvector halfvec is simpler.',
        metadata: {
          model: 'gemini-2.5-pro',
          tools: [
            {
              id: 't2-web',
              name: 'search_web',
              engine: 'tavily',
              status: 'completed',
              duration_ms: 620,
              args: { query: 'pgvector 0.8 halfvec' },
              result: [{ title: 'pgvector 0.8', url: 'https://supabase.com/blog/pgvector', snippet: '50% less RAM' }]
            }
          ],
          usage: {
            input_tokens: 24000,
            output_tokens: 1600,
            cached_tokens: 12000,
            total_tokens: 25600,
            context_tokens: 25600,
            context_window: 128000,
            llm_calls: 2
          }
        }
      }
    ]
  }
};

beforeEach(() => {
  useUIStore.setState({
    inspectorTab: 'activity',
    activeTool: null,
    activeSource: null
  });
  useChatStore.setState({
    isStreaming: false,
    currentTools: [],
    currentImages: [],
    currentMemoriesUsed: [],
    currentUsage: null,
    activeAttachments: [],
    attachments: []
  });
});

afterEach(() => {
  useUIStore.setState({ inspectorTab: null, activeTool: null, activeSource: null });
});

const renderDrawer = () =>
  render(
    <MemoryRouter initialEntries={['/c/sess-1']}>
      <InspectorDrawer sessionQuery={SESSION_QUERY} />
    </MemoryRouter>
  );

describe('InspectorDrawer (Attached Panel + Radial Usage)', () => {
  it('renders Usage first, followed by Timeline and Sources, with a turn picker', async () => {
    const user = userEvent.setup();
    renderDrawer();

    const tabs = screen.getAllByRole('tab');
    expect(tabs.map((t) => t.textContent)).toEqual(['Usage', 'Timeline', 'Sources']);
    expect(screen.getByRole('tab', { name: 'Timeline' })).toHaveAttribute('aria-selected', 'true');

    // Latest turn (2) is selected by default
    expect(screen.getByRole('button', { name: 'Turn 2' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText('search_web')).toBeInTheDocument();

    // Switch to turn 1 via scrubber
    await user.click(screen.getByRole('button', { name: 'Turn 1' }));
    expect(screen.getByRole('button', { name: 'Turn 1' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText('search_knowledge_base')).toBeInTheDocument();
  });

  it('drills into tool detail with breadcrumb navigation back to the turn', async () => {
    const user = userEvent.setup();
    renderDrawer();

    await user.click(screen.getByRole('button', { name: /search_web/i }));
    expect(screen.getByText('Input arguments')).toBeInTheDocument();
    expect(screen.getByText('Observation')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Turn 02' }));
    expect(screen.getByText('Tool Steps (1)')).toBeInTheDocument();
  });

  it('renders the Radial Capacity Arc and token split in the Usage tab', async () => {
    const user = userEvent.setup();
    renderDrawer();

    await user.click(screen.getByRole('tab', { name: 'Usage' }));

    // 25,600 / 128,000 = 20.0%
    expect(screen.getByText('20.0%')).toBeInTheDocument();
    expect(screen.getByText('50% cached')).toBeInTheDocument();
    expect(screen.getByText('Cached input')).toBeInTheDocument();
    expect(screen.getByText('Fresh input')).toBeInTheDocument();
    expect(screen.getByText('2 LLM calls')).toBeInTheDocument();

    // Scrubber updates Usage tab to turn 1 (4,400 / 128,000 = 3.4%)
    await user.click(screen.getByRole('button', { name: 'Turn 1' }));
    expect(screen.getByText('3.4%')).toBeInTheDocument();
    expect(screen.getByText('1 LLM call')).toBeInTheDocument();
  });
});
