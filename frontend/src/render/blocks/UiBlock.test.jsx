import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MessageContent } from '../MessageContent';

afterEach(() => {
  sessionStorage.clear();
});

const F = '```';
const status = (c) => c.querySelector('[data-testid="block-status"]')?.textContent;

const UI = `${F}ui
label: Itinerary
title: Kyoto, 3 days
grid 3
  metric Budget | 1200 USD | flights excluded
  metric Hotels | 2
tabs
  tab Day 1
    list
      item Fushimi Inari | early, before crowds | done
  tab Day 2
    text Arashiyama bamboo grove
kv
  Best month: March
progress Booked | 2 | 5
callout Book hotels early | warn
details Packing list
  text Rain jacket
row
  button Make it cheaper -> reply: Cut the budget to 800 USD
  button Add a day | primary
  link Map | https://maps.example.com
${F}`;

const FORMUI = `${F}ui
title: Trip settings
input Days: number = 3, required
input Name: text, required
submit Plan it
${F}`;

const renderReply = (content, props = {}) => {
  const onBlockReply = vi.fn();
  const utils = render(
    <MessageContent content={content} messageId="m1" blockMode="open" onBlockReply={onBlockReply} {...props} />
  );
  return { ...utils, onBlockReply };
};

describe('UiBlock', () => {
  it('renders the model-picked label, title and elements', () => {
    const { container } = renderReply(UI);
    const block = container.querySelector('[data-kind="ui"]');
    // The model's label only stands in when there is no title.
    expect(within(block).queryByText('Itinerary')).toBeNull();
    expect(screen.getByRole('heading', { name: 'Kyoto, 3 days' })).toBeInTheDocument();
    expect(screen.getByText('1200 USD')).toBeInTheDocument();
    expect(screen.getByText('Fushimi Inari')).toBeInTheDocument();
    expect(screen.getByText('done')).toBeInTheDocument();
    expect(screen.getByText('March')).toBeInTheDocument();
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '40');
    expect(screen.getByRole('link', { name: /Map/ })).toHaveAttribute('href', 'https://maps.example.com');
    expect(status(container)).toBe('waiting for you');
  });

  it('shows no kind label without a label header', () => {
    const { container } = renderReply(`${F}ui\ntext hello\n${F}`);
    expect(container.querySelector('.ledger-kind')).toBeNull();
    expect(status(container)).toBeUndefined();
  });

  it('switches tabs and opens details locally', async () => {
    const { onBlockReply } = renderReply(UI);
    expect(screen.queryByText('Arashiyama bamboo grove')).toBeNull();
    await userEvent.click(screen.getByRole('tab', { name: 'Day 2' }));
    expect(screen.getByText('Arashiyama bamboo grove')).toBeInTheDocument();
    expect(screen.queryByText('Rain jacket')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: /Packing list/ }));
    expect(screen.getByText('Rain jacket')).toBeInTheDocument();
    expect(onBlockReply).not.toHaveBeenCalled();
  });

  it('a button sends its reply to its message and fence index', async () => {
    const { onBlockReply } = renderReply(UI);
    await userEvent.click(screen.getByRole('button', { name: 'Make it cheaper' }));
    expect(onBlockReply).toHaveBeenCalledWith('Cut the budget to 800 USD', [], {
      replyTo: { message_id: 'm1', block_index: 0, kind: 'ui' },
    });
  });

  it('marks the pressed button once answered and disables the rest', () => {
    const { container } = renderReply(UI, { blockReplies: { 0: 'Add a day' } });
    expect(status(container)).toBe('answered');
    expect(screen.getByRole('button', { name: 'Add a day' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'Make it cheaper' })).toBeDisabled();
  });

  it('is expired in an older reply', () => {
    const { container } = renderReply(UI, { blockMode: 'expired' });
    expect(status(container)).toBe('expired');
    expect(screen.getByRole('button', { name: 'Make it cheaper' })).toBeDisabled();
  });

  it('submit checks required inputs, then sends them like a form', async () => {
    const { onBlockReply } = renderReply(FORMUI);
    await userEvent.click(screen.getByRole('button', { name: 'Plan it' }));
    expect(onBlockReply).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent('Fill in the required fields');
    await userEvent.type(screen.getByLabelText(/Name/), 'Ann');
    await userEvent.click(screen.getByRole('button', { name: 'Plan it' }));
    expect(onBlockReply).toHaveBeenCalledWith('Form "Trip settings":\nDays: 3\nName: Ann', [], {
      replyTo: { message_id: 'm1', block_index: 0, kind: 'ui' },
    });
  });

  it('shows sent values after the form was answered', () => {
    const { container } = renderReply(FORMUI, {
      blockReplies: { 0: 'Form "Trip settings":\nDays: 5\nName: Bo' },
    });
    expect(status(container)).toBe('sent');
    expect(screen.getByLabelText(/Name/)).toHaveValue('Bo');
    expect(screen.getByText('Sent to Aryama')).toBeInTheDocument();
  });

  it('shows streaming status while the fence is open', () => {
    const { container } = renderReply(`${F}ui\ntitle: T\ntext one\ntext tw`, { isStreaming: true });
    expect(status(container)).toBe('streaming');
    expect(screen.getByText('one')).toBeInTheDocument();
    expect(screen.queryByText('tw')).toBeNull();
  });
});

describe('ui richer elements', () => {
  afterEach(() => localStorage.clear());

  const renderUi = (body, props = {}) =>
    render(
      <MessageContent
        content={`${F}ui\n${body}\n${F}`}
        messageId="m1"
        blockMode="open"
        onBlockReply={props.onBlockReply || vi.fn()}
        blockReplies={props.blockReplies || null}
      />
    ).container;

  it('picks a card through the reply path and marks it picked once answered', async () => {
    const onBlockReply = vi.fn();
    const body = `title: Hotels\ngrid 2\n  card Kanra | Karasuma | 210 USD -> reply: Book Kanra\n  card Ace | Gion | 180 USD -> reply: Book Ace`;
    renderUi(body, { onBlockReply });
    await userEvent.click(screen.getAllByRole('button', { name: 'Choose' })[1]);
    expect(onBlockReply.mock.calls[0][0]).toBe('Book Ace');

    const c = renderUi(body, { blockReplies: { 0: 'Book Ace' } });
    const picked = c.querySelector('[data-card][data-pick="true"]');
    expect(picked).toHaveTextContent('Ace');
  });

  it('ticks checklist items and keeps them after a remount', async () => {
    const body = `checklist Packing\n  - [x] Passport\n  - [ ] Adapter\n  - [ ] Jacket`;
    const { unmount } = render(<MessageContent content={`${F}ui\n${body}\n${F}`} messageId="m2" blockMode="locked" />);
    expect(screen.getByTestId('checklist-count')).toHaveTextContent('1 of 3 done');
    await userEvent.click(screen.getByRole('checkbox', { name: 'Adapter' }));
    expect(screen.getByTestId('checklist-count')).toHaveTextContent('2 of 3 done');
    unmount();
    render(<MessageContent content={`${F}ui\n${body}\n${F}`} messageId="m2" blockMode="locked" />);
    expect(screen.getByTestId('checklist-count')).toHaveTextContent('2 of 3 done');
    expect(screen.getByRole('checkbox', { name: 'Adapter' })).toBeChecked();
  });

  it('moves a board item to the next column', async () => {
    const c = renderUi(`board\n  column To do\n    item Write docs\n  column Done\n    item Set up CI`);
    const cols = () => [...c.querySelectorAll('[data-board] > section')];
    expect(within(cols()[0]).getAllByText(/Write docs/)).toHaveLength(1);
    await userEvent.click(screen.getByRole('button', { name: 'Move to Done' }));
    expect(within(cols()[1]).getByText('Write docs')).toBeInTheDocument();
    expect(within(cols()[0]).queryByText('Write docs')).toBeNull();
  });

  it('recomputes outputs when a slider moves, and sends them with submit', async () => {
    const onBlockReply = vi.fn();
    const c = renderUi(
      `title: Tip\nslider Bill: 0..200 = 100 | 1 | USD\nslider Tip: 0..30 = 10 | 1 | %\noutput Total: Bill * (1 + Tip%) | usd\nsubmit Use this`,
      { onBlockReply }
    );
    expect(c.querySelector('[data-output="total"]')).toHaveTextContent('$110.00');
    fireEvent.change(screen.getByRole('slider', { name: 'Tip' }), { target: { value: '12' } });
    expect(c.querySelector('[data-output="total"]')).toHaveTextContent('$112.00');
    await userEvent.click(screen.getByRole('button', { name: 'Use this' }));
    expect(onBlockReply.mock.calls[0][0]).toBe('"Tip":\nBill: 100 USD\nTip: 12%\nTotal: $112.00');
  });
});
