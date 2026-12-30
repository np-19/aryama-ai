import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const { setSelectedModel } = vi.hoisted(() => ({ setSelectedModel: vi.fn() }));

vi.mock('../../hooks/useModels', () => ({
  useModels: () => ({
    data: [
      {
        id: 'm1',
        name: 'Gemini Flash',
        provider: 'Google',
        description: 'Fast',
        context_window: 1048576,
        supports_vision: true,
        supports_tools: true
      },
      {
        id: 'm2',
        name: 'Gemini Pro',
        provider: 'Google',
        description: 'Deep',
        context_window: 2097152,
        supports_vision: true,
        supports_tools: true
      },
      {
        id: 'm3',
        name: 'Claude Sonnet',
        provider: 'Anthropic',
        context_window: 200000
      }
    ],
    isLoading: false,
    isError: false,
    refetch: vi.fn()
  })
}));

vi.mock('../../store/useChatStore', () => ({
  useChatStore: (selector: (state: { selectedModel: string; setSelectedModel: typeof setSelectedModel; isStreaming: boolean }) => unknown) =>
    selector({ selectedModel: 'm1', setSelectedModel, isStreaming: false })
}));

import { ModelSelector } from './ModelSelector';

describe('ModelSelector', () => {
  beforeEach(() => {
    Element.prototype.scrollIntoView = vi.fn();
    setSelectedModel.mockClear();
  });

  it('opens as a listbox and selects with the keyboard', async () => {
    const user = userEvent.setup();
    render(<ModelSelector />);

    const trigger = screen.getByRole('button', { name: /gemini flash/i });
    expect(trigger).toHaveAttribute('aria-expanded', 'false');

    await user.click(trigger);
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('listbox', { name: /available models/i })).toBeInTheDocument();

    await user.keyboard('{ArrowDown}');
    await user.keyboard('{Enter}');

    expect(setSelectedModel).toHaveBeenCalledWith('m2', null);
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
  });

  it('closes on Escape without changing the model', async () => {
    const user = userEvent.setup();
    render(<ModelSelector />);

    const trigger = screen.getByRole('button', { name: /gemini flash/i });
    await user.click(trigger);
    await user.keyboard('{Escape}');

    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(setSelectedModel).not.toHaveBeenCalled();
  });

  it('filters by model and provider and selects a filtered result from the keyboard', async () => {
    const user = userEvent.setup();
    render(<ModelSelector />);

    const trigger = screen.getByRole('button', { name: /gemini flash/i });
    await user.click(trigger);
    await user.tab();
    const search = screen.getByRole('combobox', { name: /search models or providers/i });
    expect(search).toHaveFocus();

    await user.type(search, 'google pro');
    expect(screen.getAllByRole('option')).toHaveLength(1);
    expect(screen.getByRole('option')).toHaveTextContent('Gemini Pro');
    await user.clear(search);
    await user.type(search, 'unknown provider');
    expect(screen.getByRole('status')).toHaveTextContent('No matching models or providers.');
    await user.keyboard('{Enter}');
    expect(setSelectedModel).not.toHaveBeenCalled();

    await user.clear(search);
    await user.type(search, 'ANTHROPIC');
    expect(screen.getAllByRole('option')).toHaveLength(1);
    await user.keyboard('{Enter}');
    expect(setSelectedModel).toHaveBeenCalledWith('m3', null);
    expect(trigger).toHaveFocus();

    await user.click(trigger);
    expect(screen.getAllByRole('option')).toHaveLength(3);
  });
});
