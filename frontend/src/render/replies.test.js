import { describe, expect, it } from 'vitest';
import {
  blockMode,
  choicesReplyText,
  collectBlockReplies,
  formReplyText,
  initialFormValues,
  latestModelIndex,
  missingFields,
  parseFormReply,
  pickedLabels
} from './replies';
import { parseForm } from './formats/form';
import { FORM } from './__fixtures__/samples';

const formModel = () => parseForm(FORM.split('\n').slice(1, -1));

describe('answered state from history', () => {
  const messages = [
    { id: 'u1', role: 'user', content: 'Which db?' },
    { id: 'm1', role: 'model', content: '…' },
    {
      id: 'u2',
      role: 'user',
      content: 'Postgres',
      replyTo: { message_id: 'm1', block_index: 2, kind: 'choices' }
    },
    { id: 'm2', role: 'model', content: '…' },
    {
      id: 'u3',
      role: 'user',
      content: 'SQLite',
      replyTo: { message_id: 'm1', block_index: 2, kind: 'choices' }
    },
    { id: 'u4', role: 'user', content: 'plain' }
  ];

  it('maps replies to their message and fence index; the first answer wins', () => {
    const replies = collectBlockReplies(messages);
    expect([...replies.keys()]).toEqual(['m1']);
    expect(replies.get('m1')).toEqual({ 2: 'Postgres' });
  });

  it('finds the latest assistant reply and the block mode', () => {
    expect(latestModelIndex(messages)).toBe(3);
    expect(latestModelIndex([{ role: 'user' }])).toBe(-1);
    expect(blockMode({ isLatest: true, isStreaming: false })).toBe('open');
    expect(blockMode({ isLatest: true, isStreaming: true })).toBe('locked');
    expect(blockMode({ isLatest: false, isStreaming: false })).toBe('expired');
  });
});

describe('choices reply text', () => {
  const options = [{ label: 'A, with comma' }, { label: 'B' }, { label: 'C' }];

  it('is one label per line and reads back', () => {
    const text = choicesReplyText(['A, with comma', 'C']);
    expect(text).toBe('A, with comma\nC');
    expect(pickedLabels(text, options)).toEqual(['A, with comma', 'C']);
    expect(pickedLabels('something else', options)).toEqual([]);
  });
});

describe('form reply text', () => {
  it('defaults come from the spec', () => {
    const v = initialFormValues(formModel().fields);
    expect(v).toMatchObject({
      database_name: 'notes',
      postgres_version: '17',
      index: 'HNSW',
      keep_sqlite_as_backup: true,
      notes: ''
    });
  });

  it('formats as Form "<title>": + Label: value lines', () => {
    const model = formModel();
    const v = { ...initialFormValues(model.fields), notes: 'line one\nline two' };
    expect(formReplyText(model, v)).toBe(
      [
        'Form "Database settings":',
        'Database name: notes',
        'Postgres version: 17',
        'Embedding size: 768',
        'Index: HNSW',
        'Keep SQLite as backup: yes',
        'Notes: line one',
        '  line two'
      ].join('\n')
    );
    expect(parseFormReply(formReplyText(model, v), model.fields).notes).toBe('line one\nline two');
    const empty = { ...v, notes: '', keep_sqlite_as_backup: false };
    expect(formReplyText(model, empty)).toContain('Notes: —');
    expect(formReplyText(model, empty)).toContain('Keep SQLite as backup: no');
    expect(formReplyText({ fields: [] }, {})).toBe('Form:');
  });

  it('reads a sent form back into values', () => {
    const model = formModel();
    const v = { ...initialFormValues(model.fields), database_name: 'kb', index: 'IVFFlat', keep_sqlite_as_backup: false };
    expect(parseFormReply(formReplyText(model, v), model.fields)).toEqual(v);
  });

  it('round-trips a checkbox group, comma options, and labels containing colons', () => {
    const fields = parseForm([
      'Tags: checkbox [a, b c, d]',
      'Toppings: checkbox [Ham, "Ham, smoked", Olives]'
    ]).fields;
    const text = formReplyText(
      { title: 'T', fields },
      { tags: ['a', 'd'], toppings: ['Ham, smoked', 'Olives'] }
    );
    expect(text).toBe('Form "T":\nTags: a, d\nToppings: Ham, smoked, Olives');
    expect(parseFormReply(text, fields)).toEqual({
      tags: ['a', 'd'],
      toppings: ['Ham, smoked', 'Olives']
    });

    const colonFields = [{ label: 'Step 1: Goal', name: 'step_1_goal', type: 'text', options: [] }];
    const colonReply = formReplyText({ title: 'Plan', fields: colonFields }, { step_1_goal: 'Ship v2' });
    expect(parseFormReply(colonReply, colonFields)).toEqual({ step_1_goal: 'Ship v2' });
  });

  it('lists missing required fields', () => {
    const fields = parseForm([
      'Name: text, required',
      'Agree: checkbox, required',
      'Tags: checkbox [a, b], required',
      'Note: text'
    ]).fields;
    const v = initialFormValues(fields);
    expect(missingFields(fields, v).map((f) => f.name)).toEqual(['name', 'agree', 'tags']);
    expect(missingFields(fields, { ...v, name: ' x ', agree: true, tags: ['a'] })).toEqual([]);
  });
});
