import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MessageContent } from '../MessageContent';
import { CHOICES, FORM } from '../__fixtures__/samples';

afterEach(() => {
  sessionStorage.clear();
});

const F = '```';
const status = (c) => c.querySelector('[data-testid="block-status"]')?.textContent;

const renderReply = (content, props = {}) => {
  const onBlockReply = vi.fn();
  const utils = render(
    <MessageContent
      content={content}
      messageId="m1"
      blockMode="open"
      onBlockReply={onBlockReply}
      {...props}
    />
  );
  return { ...utils, onBlockReply };
};

describe('ChoicesBlock', () => {
  it('sends the picked label as a reply to its message and fence index', async () => {
    // A code fence before it counts toward block_index.
    const text = `${F}python\nx = 1\n${F}\n\nPick one:\n\n${CHOICES}`;
    const { container, onBlockReply } = renderReply(text);
    expect(status(container)).toBe('waiting for you');
    expect(screen.getByText('Which one should I set up?')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: /MongoDB Atlas/ }));
    expect(onBlockReply).toHaveBeenCalledWith('MongoDB Atlas', [], {
      replyTo: { message_id: 'm1', block_index: 1, kind: 'choices' }
    });
  });

  it('shows the answer: PICKED, the rest disabled', () => {
    const { container, onBlockReply } = renderReply(CHOICES, {
      blockReplies: { 0: 'SQLite + sqlite-vec' }
    });
    expect(status(container)).toBe('answered');
    const picked = screen.getByRole('button', { name: /SQLite \+ sqlite-vec/ });
    expect(picked).toHaveAttribute('aria-pressed', 'true');
    expect(within(picked).getByText('Picked')).toBeInTheDocument();
    expect(within(picked).getByText('Local file, no server')).toBeInTheDocument();
    expect(picked.className).toContain('bg-pick-tint');
    for (const b of screen.getAllByRole('button', { name: /Postgres|MongoDB|SQLite/ })) {
      expect(b).toBeDisabled();
    }
    expect(onBlockReply).not.toHaveBeenCalled();
  });

  it('is expired in an older reply and locked while a turn streams', async () => {
    const { container, unmount, onBlockReply } = renderReply(CHOICES, { blockMode: 'expired' });
    expect(status(container)).toBe('expired');
    const opt = screen.getByRole('button', { name: /MongoDB Atlas/ });
    expect(opt).toBeDisabled();
    await userEvent.click(opt);
    expect(onBlockReply).not.toHaveBeenCalled();
    unmount();

    const locked = renderReply(CHOICES, { blockMode: 'locked' });
    expect(status(locked.container)).toBeUndefined();
    expect(screen.getByRole('button', { name: /MongoDB Atlas/ })).toBeDisabled();
  });

  it('an answered block in an older reply still shows its answer', () => {
    const { container } = renderReply(CHOICES, {
      blockMode: 'expired',
      blockReplies: { 0: 'MongoDB Atlas' }
    });
    expect(status(container)).toBe('answered');
    expect(screen.getByText('Picked')).toBeInTheDocument();
  });

  it('multi: checkboxes and SEND', async () => {
    const text = `${F}choices\nquestion: Which features?\nmulti: yes\n- Search | full text\n- Tags\n- Sync\n${F}`;
    const { onBlockReply } = renderReply(text);
    const send = screen.getByRole('button', { name: 'Send' });
    expect(send).toBeDisabled();

    await userEvent.click(screen.getByRole('checkbox', { name: 'Sync' }));
    await userEvent.click(screen.getByRole('checkbox', { name: /Search/ }));
    expect(screen.getByText('2 selected')).toBeInTheDocument();
    await userEvent.click(send);
    // Spec order, one per line.
    expect(onBlockReply).toHaveBeenCalledWith('Search\nSync', [], {
      replyTo: { message_id: 'm1', block_index: 0, kind: 'choices' }
    });
  });

  it('multi answered: picks checked and marked, no SEND', () => {
    const text = `${F}choices multi\nquestion: Which?\n- Search\n- Tags\n- Sync\n${F}`;
    renderReply(text, { blockReplies: { 0: 'Search\nSync' } });
    expect(screen.queryByRole('button', { name: 'Send' })).not.toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: /Search/ })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: /Tags/ })).not.toBeChecked();
    expect(screen.getByRole('checkbox', { name: /Sync/ })).toBeDisabled();
    expect(screen.getAllByText('Picked')).toHaveLength(2);
  });

  it('supports custom Other answer and independent duplicate-label checkboxes', async () => {
    const { onBlockReply, unmount } = renderReply(CHOICES);
    await userEvent.click(screen.getByTestId('choices-other-toggle'));
    await userEvent.type(screen.getByRole('textbox', { name: 'Other answer' }), 'DuckDB');
    await userEvent.click(screen.getByRole('button', { name: 'Reply' }));
    expect(onBlockReply).toHaveBeenCalledWith('DuckDB', [], {
      replyTo: { message_id: 'm1', block_index: 0, kind: 'choices' }
    });
    unmount();

    const dupes = `${F}choices multi\nquestion: Which?\n- Fast | local\n- Fast | cloud\n${F}`;
    renderReply(dupes);
    const boxes = screen.getAllByRole('checkbox');
    await userEvent.click(boxes[0]);
    expect(boxes[0]).toBeChecked();
    expect(boxes[1]).not.toBeChecked();
  });
});

describe('FormBlock', () => {
  it('renders every field type with defaults and the submit label', () => {
    const { container } = renderReply(FORM);
    expect(status(container)).toBe('6 fields');
    expect(screen.getByLabelText(/Database name/)).toHaveValue('notes');
    expect(screen.getByRole('combobox', { name: /Postgres version/ })).toHaveTextContent('17');
    expect(screen.getByLabelText(/Embedding size/)).toHaveValue(768);
    expect(screen.getByRole('radio', { name: 'HNSW' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: /Keep SQLite as backup/ })).toBeChecked();
    expect(screen.getByLabelText(/Notes/).tagName).toBe('TEXTAREA');
    expect(screen.getByRole('button', { name: 'Prepare config' })).toBeEnabled();
  });

  it('picks a select option from its own list, by click and by keyboard', async () => {
    const { onBlockReply } = renderReply(FORM);
    const version = screen.getByRole('combobox', { name: /Postgres version/ });
    await userEvent.click(version);
    expect(version).toHaveAttribute('aria-expanded', 'true');
    const options = screen.getAllByRole('option');
    expect(options.find((o) => o.getAttribute('aria-selected') === 'true')).toHaveTextContent('17');
    await userEvent.click(options[0]);
    expect(version).toHaveAttribute('aria-expanded', 'false');
    const first = version.textContent;
    expect(first).not.toBe('17');

    version.focus();
    await userEvent.keyboard('{ArrowDown}{End}{Enter}');
    expect(version).not.toHaveTextContent(first);
    await userEvent.click(screen.getByRole('button', { name: 'Prepare config' }));
    expect(onBlockReply.mock.calls[0][0]).toContain(`Postgres version: ${version.textContent}`);
  });

  it('focuses the first missing required field instead of sending', async () => {
    const { onBlockReply } = renderReply(FORM);
    const name = screen.getByLabelText(/Database name/);
    const size = screen.getByLabelText(/Embedding size/);
    await userEvent.clear(name);
    await userEvent.clear(size);
    await userEvent.click(screen.getByRole('button', { name: 'Prepare config' }));

    expect(onBlockReply).not.toHaveBeenCalled();
    expect(name).toHaveFocus();
    expect(name).toHaveAttribute('aria-invalid', 'true');
    expect(size).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByRole('alert')).toHaveTextContent('Fill in the required fields');
  });

  it('sends Form "<title>": with one Label: value per line', async () => {
    const { onBlockReply } = renderReply(`Intro\n\n${FORM}`);
    await userEvent.clear(screen.getByLabelText(/Database name/));
    await userEvent.type(screen.getByLabelText(/Database name/), 'kb');
    await userEvent.click(screen.getByRole('radio', { name: 'IVFFlat' }));
    await userEvent.click(screen.getByRole('button', { name: 'Prepare config' }));

    expect(onBlockReply).toHaveBeenCalledWith(
      [
        'Form "Database settings":',
        'Database name: kb',
        'Postgres version: 17',
        'Embedding size: 768',
        'Index: IVFFlat',
        'Keep SQLite as backup: yes',
        'Notes: —'
      ].join('\n'),
      [],
      { replyTo: { message_id: 'm1', block_index: 0, kind: 'form' } }
    );
  });

  it('after sending: values from the reply, fields disabled, "sent"', () => {
    const reply = 'Form "Database settings":\nDatabase name: kb\nIndex: IVFFlat\nKeep SQLite as backup: no';
    const { container } = renderReply(FORM, { blockReplies: { 0: reply }, blockMode: 'expired' });
    expect(status(container)).toBe('sent');
    expect(screen.getByLabelText(/Database name/)).toHaveValue('kb');
    expect(screen.getByLabelText(/Database name/)).toBeDisabled();
    expect(screen.getByRole('radio', { name: 'IVFFlat' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: /Keep SQLite/ })).not.toBeChecked();
    expect(screen.queryByRole('button', { name: 'Prepare config' })).not.toBeInTheDocument();
    expect(screen.getByText('Sent to Aryama')).toBeInTheDocument();
  });

  it('is expired in an older reply', () => {
    const { container } = renderReply(FORM, { blockMode: 'expired' });
    expect(status(container)).toBe('expired');
    expect(screen.getByLabelText(/Database name/)).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Prepare config' })).not.toBeInTheDocument();
  });

  it('is disabled while a turn streams', () => {
    renderReply(FORM, { blockMode: 'locked' });
    expect(screen.getByLabelText(/Database name/)).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Prepare config' })).toBeDisabled();
  });

  it('renders example hints as placeholders and still enforces required', async () => {
    const hinted = `${F}form\ntitle: Resume\nTarget job: text = e.g. Senior Engineer, required\nsubmit: Go\n${F}`;
    const { onBlockReply } = renderReply(hinted);
    const input = screen.getByLabelText(/Target job/);
    expect(input).toHaveValue('');
    expect(input).toHaveAttribute('placeholder', 'e.g. Senior Engineer');
    await userEvent.click(screen.getByRole('button', { name: 'Go' }));
    expect(onBlockReply).not.toHaveBeenCalled();
    expect(input).toHaveAttribute('aria-invalid', 'true');
  });

  it('preserves semantic email/url input types and highlights invalid radio/checkbox groups', async () => {
    const form = `${F}form\ntitle: Contact\nEmail: email, required\nPlan: radio [Free, Pro], required\nAgree: checkbox, required\nsubmit: Go\n${F}`;
    const { onBlockReply } = renderReply(form);
    const emailInput = screen.getByLabelText(/Email/);
    expect(emailInput).toHaveAttribute('type', 'email');

    await userEvent.type(emailInput, 'not-an-email');
    await userEvent.click(screen.getByRole('button', { name: 'Go' }));
    expect(onBlockReply).not.toHaveBeenCalled();
    expect(screen.getByRole('radio', { name: 'Free' }).closest('label').className).toContain('border-warning');
    expect(screen.getByRole('checkbox', { name: /Agree/ }).closest('label').className).toContain('border-warning');

    await userEvent.click(screen.getByRole('radio', { name: 'Pro' }));
    await userEvent.click(screen.getByRole('checkbox', { name: /Agree/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Go' }));
    expect(onBlockReply).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent('Enter a valid email or URL');
  });
});
