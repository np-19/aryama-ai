import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { IntegrationsPanel } from './IntegrationsPanel';
import { apiRequest } from '../../lib/api';
import { useAuthStore } from '../../store/useAuthStore';

vi.mock('../../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/api')>();
  return {
    ...actual,
    apiRequest: vi.fn(),
  };
});

interface MockApiOptions {
  method?: string;
  body?: {
    models?: unknown;
  };
}

const renderPanel = (view: 'models' | 'integrations' = 'models') => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <IntegrationsPanel view={view} />
    </QueryClientProvider>
  );
};

describe('IntegrationsPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useAuthStore.setState({ user: { id: 'u1', email: 'test@aryama.ai' } });
  });

  it('keeps model management out of the provider connections view', async () => {
    vi.mocked(apiRequest).mockImplementation((async (url: string) => url === '/api/integrations'
      ? [{ id: 'conn-1', provider: 'openai', name: 'OpenAI Work', base_url: 'api.openai.com', models: [] }]
      : []) as typeof apiRequest);

    renderPanel('integrations');

    expect(await screen.findByText('OpenAI Work')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Replace key for OpenAI Work' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Models' })).not.toBeInTheDocument();
  });

  it('loads provider catalog models, filters, toggles, and saves changes', async () => {
    const user = userEvent.setup();
    vi.mocked(apiRequest).mockImplementation((async (url: string, opts?: MockApiOptions) => {
      if (url === '/api/integrations' && !opts) {
        return [
          {
            id: 'conn-1',
            provider: 'openai',
            name: 'OpenAI Work',
            base_url: 'api.openai.com',
            key_suffix: '4c8e',
            models: [{ id: 'gpt-4.1', vision: true, tools: true }],
          },
        ];
      }
      if (url === '/api/chat/models') {
        return [
          { id: 'aryama:gemini-2.5-flash', name: 'gemini-2.5-flash', is_default: true },
          { id: 'connected:conn-1:gpt-4.1', name: 'gpt-4.1', connection_id: 'conn-1', provider: 'OpenAI Work', is_default: false },
        ];
      }
      if (url === '/api/integrations/conn-1/models' && !opts) {
        return { models: ['gpt-4.1', 'gpt-4o', 'o3-mini'] };
      }
      if (url === '/api/integrations/conn-1/models' && opts?.method === 'PUT') {
        return { id: 'conn-1', models: opts.body?.models };
      }
      return {};
    }) as typeof apiRequest);

    renderPanel();

    expect(await screen.findByText('OpenAI Work')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Models/i }));

    // Load catalog from provider
    await user.click(screen.getByRole('button', { name: 'Load from provider' }));
    expect(await screen.findByText('o3-mini')).toBeInTheDocument();
    expect(screen.getByText('gpt-4o')).toBeInTheDocument();

    // Filter models
    const filter = screen.getByPlaceholderText('Filter models…');
    await user.type(filter, 'o3');
    expect(screen.getByText('o3-mini')).toBeInTheDocument();
    expect(screen.queryByText('gpt-4o')).toBeNull();

    // Enable o3-mini
    const list = screen.getByRole('list', { name: 'Models' });
    await user.click(within(list).getByLabelText('o3-mini'));

    // Save changes
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => {
      expect(apiRequest).toHaveBeenCalledWith('/api/integrations/conn-1/models', {
        method: 'PUT',
        body: {
          models: [
            { id: 'gpt-4.1', vision: true, tools: true },
            { id: 'o3-mini', vision: false, tools: true },
          ],
        },
      });
    });
  });

  it('supports adding a manual model ID alongside catalog loading', async () => {
    const user = userEvent.setup();
    vi.mocked(apiRequest).mockImplementation((async (url: string, opts?: MockApiOptions) => {
      if (url === '/api/integrations' && !opts) {
        return [
          {
            id: 'conn-2',
            provider: 'custom',
            name: 'Custom LLM',
            base_url: 'https://llm.example/v1',
            key_suffix: '9a2b',
            models: [],
          },
        ];
      }
      if (url === '/api/chat/models') return [];
      if (url === '/api/integrations/conn-2/models' && !opts) {
        return { models: null };
      }
      if (url === '/api/integrations/conn-2/models' && opts?.method === 'PUT') {
        return { id: 'conn-2', models: opts.body?.models };
      }
      return {};
    }) as typeof apiRequest);

    renderPanel();

    expect(await screen.findByText('Custom LLM')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Models/i }));

    // Attempt load -> shows notice when provider has no model list
    await user.click(screen.getByRole('button', { name: 'Load from provider' }));
    expect(await screen.findByText(/No model list is available/i)).toBeInTheDocument();

    // Switch to Manual model ID mode and add a custom model
    await user.click(screen.getByRole('button', { name: 'Manual model ID' }));
    const input = screen.getByLabelText('Model ID');
    await user.type(input, 'ft:custom-model-v2');
    await user.click(screen.getByRole('button', { name: 'Add model' }));

    expect(screen.getByText('ft:custom-model-v2')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => {
      expect(apiRequest).toHaveBeenCalledWith('/api/integrations/conn-2/models', {
        method: 'PUT',
        body: {
          models: [{ id: 'ft:custom-model-v2', vision: false, tools: false }],
        },
      });
    });
  });

  it('auto-fills and persists rich metadata discovered from a provider catalog', async () => {
    const user = userEvent.setup();
    vi.mocked(apiRequest).mockImplementation((async (url: string, opts?: MockApiOptions) => {
      if (url === '/api/integrations' && !opts) {
        return [
          {
            id: 'conn-3',
            provider: 'custom',
            name: 'OpenRouter',
            base_url: 'https://openrouter.ai/api/v1',
            key_suffix: '7777',
            models: [],
          },
        ];
      }
      if (url === '/api/chat/models') return [];
      if (url === '/api/integrations/conn-3/models' && !opts) {
        return {
          models: [
            {
              id: 'anthropic/claude-sonnet-4-5',
              name: 'Claude Sonnet 4.5',
              context_window: 200000,
              vision: true,
              tools: true,
              thinking: true,
            },
          ],
        };
      }
      if (url === '/api/integrations/conn-3/models' && opts?.method === 'PUT') {
        return { id: 'conn-3', models: opts.body?.models };
      }
      return {};
    }) as typeof apiRequest);

    renderPanel();

    expect(await screen.findByText('OpenRouter')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Models/i }));
    await user.click(screen.getByRole('button', { name: 'Load from provider' }));

    expect(await screen.findByText('Claude Sonnet 4.5')).toBeInTheDocument();
    expect(screen.getByText(/200k/i)).toBeInTheDocument();

    const list = screen.getByRole('list', { name: 'Models' });
    await user.click(within(list).getByLabelText(/Claude Sonnet 4\.5/));
    await user.click(screen.getByRole('button', { name: 'Save changes' }));

    await waitFor(() => {
      expect(apiRequest).toHaveBeenCalledWith('/api/integrations/conn-3/models', {
        method: 'PUT',
        body: {
          models: [
            {
              id: 'anthropic/claude-sonnet-4-5',
              name: 'Claude Sonnet 4.5',
              context_window: 200000,
              vision: true,
              tools: true,
              thinking: true,
            },
          ],
        },
      });
    });
  });

  it('shows detected capabilities before enabling and refreshes stale metadata on reload', async () => {
    const user = userEvent.setup();
    vi.mocked(apiRequest).mockImplementation((async (url: string, opts?: MockApiOptions) => {
      if (url === '/api/integrations' && !opts) {
        return [
          {
            id: 'conn-4',
            provider: 'openai',
            name: 'OpenAI Legacy',
            base_url: 'https://api.openai.com/v1',
            key_suffix: '1111',
            models: [{ id: 'gpt-4.1', name: 'gpt-4.1', context_window: 32768, vision: false, tools: false, thinking: true }],
          },
        ];
      }
      if (url === '/api/chat/models') return [];
      if (url === '/api/integrations/conn-4/models' && !opts) {
        return {
          models: [
            { id: 'gpt-4.1', name: 'GPT-4.1', context_window: 1047576, vision: true, tools: true, thinking: false },
            { id: 'o3-mini', name: 'o3 Mini', context_window: 200000, vision: false, tools: true, thinking: true },
          ],
        };
      }
      if (url === '/api/integrations/conn-4/models' && opts?.method === 'PUT') {
        return { id: 'conn-4', models: opts.body?.models };
      }
      return {};
    }) as typeof apiRequest);

    renderPanel();

    expect(await screen.findByText('OpenAI Legacy')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Models/i }));
    await user.click(screen.getByRole('button', { name: 'Load from provider' }));

    // Unchecked o3-mini displays detected capabilities (Tools + Thinking) and 200k context
    const list = screen.getByRole('list', { name: 'Models' });
    const o3Row = within(list).getByText('o3 Mini').closest('[role="listitem"]') as HTMLElement;
    expect(within(o3Row).getByText('200k')).toBeInTheDocument();
    expect(within(o3Row).getByText('Tools')).toBeInTheDocument();
    expect(within(o3Row).getByText('Thinking')).toBeInTheDocument();

    // Existing gpt-4.1 had its stale 32768 context and capabilities refreshed
    expect(within(list).getByText('1.05M')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => {
      expect(apiRequest).toHaveBeenCalledWith('/api/integrations/conn-4/models', {
        method: 'PUT',
        body: {
          models: [
            { id: 'gpt-4.1', name: 'GPT-4.1', context_window: 1047576, vision: true, tools: true, thinking: false },
          ],
        },
      });
    });
  });
});
