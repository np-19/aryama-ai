import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';

vi.mock('./MessageItem', () => ({
  MessageItem: ({ message, modelLabel }: { message: { id: string; content: string }; modelLabel?: string }) => (
    <div data-testid={`message-${message.id}`}>{message.content}{modelLabel && <span>{modelLabel}</span>}</div>
  )
}));

vi.mock('@tanstack/react-virtual', () => ({
  useVirtualizer: (options: { count: number }) => ({
    getTotalSize: () => options.count * 100,
    getVirtualItems: () =>
      Array.from({ length: Math.min(2, options.count) }, (_, index) => ({
        key: index,
        index,
        start: index * 100
      })),
    measure: () => {},
    measureElement: () => {},
    scrollToIndex: () => {}
  })
}));

import { MessageList } from './MessageList';
import type { ChatMessageItem } from './MessageItem';

const messages: ChatMessageItem[] = [
  { id: 'u1', role: 'user', content: 'Question', tools: [], images: [], createdAt: null },
  { id: 'm1', role: 'model', content: 'Answer', tools: [], images: [], createdAt: null }
];

describe('MessageList', () => {
  beforeEach(() => {
    Element.prototype.scrollTo = vi.fn();
  });

  it('exposes the transcript as a polite live log', () => {
    render(<MessageList messages={messages} isStreaming={false} />);

    const log = screen.getByRole('log', { name: 'Conversation' });
    expect(log).toHaveAttribute('aria-live', 'polite');
    expect(log).toHaveAttribute('aria-busy', 'false');
  });

  it('renders every message below the virtualization threshold', () => {
    render(<MessageList messages={messages} isStreaming={false} />);

    expect(screen.getByTestId('message-u1')).toHaveTextContent('Question');
    expect(screen.getByTestId('message-m1')).toHaveTextContent('Answer');
    expect(screen.queryByRole('button', { name: /jump to latest/i })).not.toBeInTheDocument();
  });

  it('shows the model display name rather than its id at the end of a reply', () => {
    const reply = { ...messages[1], model: 'gemini-3.5-flash-lite' };
    render(
      <MessageList
        messages={[messages[0], reply]}
        models={[{ id: 'gemini-3.5-flash-lite', name: 'Gemini 3.5 Flash Lite', provider: 'gemini', model_name: 'gemini-3.5-flash-lite' }]}
        isStreaming={false}
      />
    );

    expect(screen.getByTestId('message-m1')).toHaveTextContent('Gemini 3.5 Flash Lite');
    expect(screen.queryByText('gemini-3.5-flash-lite')).not.toBeInTheDocument();
  });

  it('marks the log busy while a turn streams', () => {
    render(<MessageList messages={messages} isStreaming />);
    expect(screen.getByRole('log')).toHaveAttribute('aria-busy', 'true');
  });

  it('windows long transcripts instead of mounting every turn', () => {
    const long: ChatMessageItem[] = Array.from({ length: 30 }, (_, index) => ({
      id: `m${index}`,
      role: index % 2 === 0 ? 'user' : 'model',
      content: `Turn ${index}`,
      tools: [],
      images: [],
      createdAt: null
    }));

    render(<MessageList messages={long} isStreaming={false} />);

    expect(screen.getByTestId('message-m0')).toBeInTheDocument();
    expect(screen.getByTestId('message-m1')).toBeInTheDocument();
    expect(screen.queryByTestId('message-m2')).not.toBeInTheDocument();
  });
});
