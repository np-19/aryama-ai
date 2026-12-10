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
      }
    ],
    isLoading: false,
    isError: false,
    refetch: vi.fn()
  })
}));

vi.mock('../../store/useChatStore', () => ({
  useChatStore: (selector) =>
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

    expect(setSelectedModel).toHaveBeenCalledWith('m2');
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
});
