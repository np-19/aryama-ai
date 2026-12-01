import { beforeAll, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MessageList } from '../components/chat/MessageList';
import { normalizeHistory } from '../lib/messages';
import { streamChatResponse } from '../lib/stream';
import { CHOICES, FORM } from './__fixtures__/samples';

// The reply path end to end on the frontend: what is sent, and how answered
// state comes back from history after a reload.

beforeAll(() => {
  // jsdom has no layout APIs; MessageList scrolls to the latest turn.
  Element.prototype.scrollTo ||= () => {};
});

const sse = (...events) =>
  new Response(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(''), {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream' }
  });

describe('streamChatResponse', () => {
  it('sends prompt + reply_to as form fields', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(sse({ type: 'done' }));
    const replyTo = { message_id: 'm1', block_index: 2, kind: 'form' };
    await streamChatResponse({
      prompt: 'Form "Setup":\nName: notes',
      sessionId: 's1',
      replyTo,
      onEvent: () => {}
    });
    const body = fetchMock.mock.calls[0][1].body;
    expect(body.get('prompt')).toBe('Form "Setup":\nName: notes');
    expect(JSON.parse(body.get('reply_to'))).toEqual(replyTo);
  });

  it('sends no reply_to for an ordinary turn', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(sse({ type: 'done' }));
    await streamChatResponse({ prompt: 'Hello', onEvent: () => {} });
    expect(fetchMock.mock.calls[0][1].body.has('reply_to')).toBe(false);
  });
});

// A session as GET /api/chat/sessions/:id returns it: an older reply with a form
// that was never answered, a reply with choices that was answered, and a latest
// reply with choices waiting for an answer.
const HISTORY = [
  { id: 'u1', role: 'user', content: 'Set up a database', metadata: {} },
  { id: 'm1', role: 'model', content: `Fill this in:\n\n${FORM}`, metadata: {} },
  { id: 'u2', role: 'user', content: 'Actually, compare first', metadata: {} },
  { id: 'm2', role: 'model', content: `Options:\n\n${CHOICES}`, metadata: {} },
  {
    id: 'u3',
    role: 'user',
    content: 'MongoDB Atlas',
    metadata: { reply_to: { message_id: 'm2', block_index: 0, kind: 'choices' } }
  },
  { id: 'm3', role: 'model', content: `Atlas it is. Which tier?\n\n${CHOICES}`, metadata: {} }
];

describe('answered state after reload', () => {
  it('normalizeHistory passes reply_to through', () => {
    const msgs = normalizeHistory(HISTORY);
    expect(msgs.find((m) => m.id === 'u3').replyTo).toEqual({
      message_id: 'm2',
      block_index: 0,
      kind: 'choices'
    });
    expect(msgs.find((m) => m.id === 'u1').replyTo).toBeNull();
  });

  it('renders answered, expired and open blocks and the compact reply', async () => {
    const onBlockReply = vi.fn();
    const { container } = render(
      <MessageList
        messages={normalizeHistory(HISTORY)}
        isStreaming={false}
        onBlockReply={onBlockReply}
      />
    );
    const blocks = container.querySelectorAll('section.ledger-block');
    const statusOf = (el) => within(el).getByTestId('block-status').textContent;
    expect(blocks).toHaveLength(3);

    // Older unanswered form → expired.
    expect(statusOf(blocks[0])).toBe('expired');
    expect(within(blocks[0]).getByLabelText(/Database name/)).toBeDisabled();

    // Answered choices → its pick, even though it is no longer the latest reply.
    expect(statusOf(blocks[1])).toBe('answered');
    const picked = within(blocks[1]).getByRole('button', { name: /MongoDB Atlas/ });
    expect(within(picked).getByText('Picked')).toBeInTheDocument();

    // The answer itself renders compactly with a CHOICE label.
    const labels = screen.getAllByTestId('reply-label');
    expect(labels).toHaveLength(1);
    expect(labels[0]).toHaveTextContent('Choice');
    expect(screen.getByText('MongoDB Atlas', { selector: 'p' }).parentElement.className).toContain(
      'font-mono'
    );

    // Latest reply → open; picking sends a reply to m3.
    expect(statusOf(blocks[2])).toBe('waiting for you');
    await userEvent.click(within(blocks[2]).getByRole('button', { name: /SQLite/ }));
    expect(onBlockReply).toHaveBeenCalledWith('SQLite + sqlite-vec', [], {
      replyTo: { message_id: 'm3', block_index: 0, kind: 'choices' }
    });
  });

  it('locks the latest reply while a turn streams', () => {
    const { container } = render(
      <MessageList messages={normalizeHistory(HISTORY)} isStreaming onBlockReply={vi.fn()} />
    );
    const last = [...container.querySelectorAll('section.ledger-block')].at(-1);
    expect(within(last).getByRole('button', { name: /SQLite/ })).toBeDisabled();
    expect(within(last).queryByTestId('block-status')).toBeNull();
  });
});
