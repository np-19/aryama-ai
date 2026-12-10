import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { TemporaryChatMenu } from './TemporaryChatMenu';
import { useChatStore } from '../../store/useChatStore';
import { streamChatResponse } from '../../lib/stream';

const done = () =>
  new Response('data: {"type":"done"}\n\n', {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream' }
  });

afterEach(() => {
  vi.restoreAllMocks();
  useChatStore.getState().setTemporaryPersonalized(true);
});

describe('TemporaryChatMenu', () => {
  it('switches between personalized and unpersonalized and remembers the choice', async () => {
    const user = userEvent.setup();
    render(<TemporaryChatMenu />);

    await user.click(screen.getByRole('button', { name: 'Temporary chat: Personalized' }));
    expect(screen.getByRole('menuitemradio', { name: /^Personalized/ })).toHaveAttribute(
      'aria-checked',
      'true'
    );

    await user.click(screen.getByRole('menuitemradio', { name: /Unpersonalized/ }));
    expect(useChatStore.getState().temporaryPersonalized).toBe(false);
    expect(localStorage.getItem('bench.temporaryPersonalized')).toBe('false');
    await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument());
    expect(screen.getByRole('button', { name: 'Temporary chat: Unpersonalized' })).toBeInTheDocument();
  });
});

describe('streamChatResponse temporary fields', () => {
  it('sends temp_personalized only with a temporary chat', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => done());

    await streamChatResponse({ prompt: 'a', isTemporary: true, temporaryPersonalized: true, onEvent: () => {} });
    await streamChatResponse({ prompt: 'b', isTemporary: true, temporaryPersonalized: false, onEvent: () => {} });
    await streamChatResponse({ prompt: 'c', isTemporary: false, temporaryPersonalized: true, onEvent: () => {} });

    const bodies = fetchMock.mock.calls.map((call) => call[1].body);
    expect(bodies[0].get('is_temporary')).toBe('true');
    expect(bodies[0].get('temp_personalized')).toBe('true');
    expect(bodies[1].has('temp_personalized')).toBe(false);
    expect(bodies[2].has('is_temporary')).toBe(false);
    expect(bodies[2].has('temp_personalized')).toBe(false);
  });
});
