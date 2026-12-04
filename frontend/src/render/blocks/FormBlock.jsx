import { useId, useState } from 'react';
import { Check } from 'lucide-react';
import { BlockFrame } from '../BlockFrame';
import { DateField } from '../../components/ui/DateField';
import { Select } from '../../components/ui/Select';
import {
  formatInvalidFields,
  formReplyText,
  initialFormValues,
  missingFields,
  parseFormReply,
  readDraft,
  writeDraft
} from '../replies';
import { cn } from '../../lib/cn';
import { InlineText } from './InlineText';

// ```form — fields per the grammar (text, textarea, number, select, radio,
// checkbox, date). Submitting checks required fields (focuses the first missing
// one), then sends `Form "<title>":` + `Label: value` lines as the user's next
// turn. After that the fields are disabled and the status reads "sent".
//
// interaction = {mode: 'open'|'locked'|'expired', reply, onReply(text)} from
// MessageContent; `reply` is the text of the user turn that answered it.

const LABEL = 'text-xs font-medium text-ink-soft';
const INPUT =
  'w-full min-w-0 rounded-bench border border-(--block-border) bg-(--surface) px-3 py-2 text-field text-ink outline-none transition-colors placeholder:text-note enabled:hover:border-line-strong focus:border-accent focus:ring-2 focus:ring-accent/15 disabled:opacity-60 aria-invalid:border-warning';

const Req = () => (
  <span className="text-ink" aria-hidden="true">
    {' '}*
  </span>
);

// Also used by the ui block's `input` element.
export function Field({ field, id, value, disabled, invalid, onChange }) {
  const { type, inputType, label, options = [], required, name, placeholder } = field;
  const common = { 'data-field': name, disabled, 'aria-invalid': invalid || undefined };

  if (type === 'textarea') {
    return (
      <div className="flex min-w-0 flex-col gap-1.5 @[520px]:col-span-2">
        <label htmlFor={id} className={LABEL}>
          {label}
          {required ? <Req /> : null}
        </label>
        <textarea
          id={id}
          {...common}
          required={required}
          placeholder={placeholder}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className={cn(INPUT, 'min-h-[68px] resize-y')}
        />
      </div>
    );
  }

  if (type === 'select') {
    return (
      <div className="flex min-w-0 flex-col gap-1.5">
        <label htmlFor={id} className={LABEL}>
          {label}
          {required ? <Req /> : null}
        </label>
        <Select
          id={id}
          {...common}
          aria-required={required || undefined}
          invalid={invalid}
          value={value}
          onChange={onChange}
          options={options}
          variant="bare"
          className={INPUT}
        />
      </div>
    );
  }

  if (type === 'date') {
    return (
      <div className="flex min-w-0 flex-col gap-1.5">
        <label htmlFor={id} className={LABEL}>
          {label}
          {required ? <Req /> : null}
        </label>
        <DateField
          id={id}
          {...common}
          aria-required={required || undefined}
          invalid={invalid}
          value={value}
          onChange={onChange}
          placeholder={placeholder || 'Pick a date'}
          variant="bare"
          className={INPUT}
        />
      </div>
    );
  }

  if (type === 'radio' || (type === 'checkbox' && options.length)) {
    const multi = type === 'checkbox';
    return (
      <fieldset className="m-0 flex min-w-0 flex-col gap-1.5 border-0 p-0" aria-invalid={invalid || undefined}>
        <legend className={cn(LABEL, 'mb-1 p-0')}>
          {label}
          {required ? <Req /> : null}
        </legend>
        <div className="flex flex-wrap gap-2">
          {options.map((o, k) => {
            const checked = multi ? value.includes(o) : value === o;
            return (
              <label
                key={o}
                className={cn(
                  'inline-flex items-center gap-2 rounded-bench border px-3.5 py-1.5 text-small transition-all',
                  checked
                    ? 'border-accent bg-pick-tint font-medium text-ink ring-1 ring-accent/25'
                    : invalid
                      ? 'border-warning bg-(--surface) text-ink-soft'
                      : cn('border-(--block-border) bg-(--surface) text-ink-soft', !disabled && 'hover:border-line-strong hover:bg-hover'),
                  disabled ? 'cursor-not-allowed opacity-60' : 'cursor-pointer'
                )}
              >
                <span className="relative inline-flex size-3.5 shrink-0 items-center justify-center">
                  <input
                    type={multi ? 'checkbox' : 'radio'}
                    name={id}
                    id={`${id}-${k}`}
                    data-field={k === 0 ? name : undefined}
                    disabled={disabled}
                    className={cn(
                      'peer size-3.5 appearance-none border border-line-strong bg-(--surface) transition-colors checked:border-accent checked:bg-accent focus-visible:outline-1 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:cursor-not-allowed',
                      multi ? 'rounded-bench' : 'rounded-full'
                    )}
                    checked={checked}
                    onChange={() =>
                      onChange(multi ? (value.includes(o) ? value.filter((v) => v !== o) : [...value, o]) : o)
                    }
                  />
                  {multi ? (
                    <Check
                      aria-hidden="true"
                      className="pointer-events-none absolute size-2.5 stroke-[2.5] text-accent-ink opacity-0 peer-checked:opacity-100"
                    />
                  ) : (
                    <span
                      aria-hidden="true"
                      className="pointer-events-none absolute size-1.5 rounded-full bg-accent-ink opacity-0 peer-checked:opacity-100"
                    />
                  )}
                </span>
                <span>{o}</span>
              </label>
            );
          })}
        </div>
      </fieldset>
    );
  }

  if (type === 'checkbox') {
    return (
      <div className="flex min-w-0 flex-col justify-end gap-1.5 @[520px]:col-span-2">
        <label
          className={cn(
            'flex items-center gap-2.5 rounded-bench border bg-(--surface) px-3.5 py-2.5 text-field text-ink transition-colors',
            invalid ? 'border-warning' : 'border-(--block-border)',
            disabled ? 'cursor-not-allowed opacity-60' : 'cursor-pointer hover:border-line-strong hover:bg-hover'
          )}
        >
          <span className="relative inline-flex size-4 shrink-0 items-center justify-center">
            <input
              type="checkbox"
              id={id}
              {...common}
              className={cn(
                'peer size-4 appearance-none rounded-bench border bg-(--surface) transition-colors checked:border-accent checked:bg-accent focus-visible:outline-1 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:cursor-not-allowed',
                invalid ? 'border-warning' : 'border-line-strong'
              )}
              checked={value === true}
              onChange={(e) => onChange(e.target.checked)}
            />
            <Check
              aria-hidden="true"
              className="pointer-events-none absolute size-3 stroke-[2.5] text-accent-ink opacity-0 peer-checked:opacity-100"
            />
          </span>
          <span>
            {label}
            {required ? <Req /> : null}
          </span>
        </label>
      </div>
    );
  }

  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <label htmlFor={id} className={LABEL}>
        {label}
        {required ? <Req /> : null}
      </label>
      <input
        id={id}
        type={inputType || (type === 'number' ? 'number' : 'text')}
        {...common}
        required={required}
        placeholder={placeholder}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className={INPUT}
      />
    </div>
  );
}

// Rendered once inline and again in the EXPAND modal, so ids come from its own useId.
function FormBody({ model, values, setValue, missing, errorText, disabled, sent, mode, onSubmit }) {
  const uid = useId();
  const fields = model.fields || [];

  return (
    <form
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit(e.currentTarget);
      }}
      className="@container"
    >
      {model.description ? (
        <p className="mt-0 mb-2.5 text-aside text-muted">
          <InlineText text={model.description} />
        </p>
      ) : null}
      <div className="grid grid-cols-1 gap-x-4 gap-y-3.5 @[520px]:grid-cols-2">
        {fields.map((f) => (
          <Field
            key={f.name}
            field={f}
            id={`${uid}-${f.name}`}
            value={values[f.name]}
            disabled={disabled}
            invalid={missing.includes(f.name)}
            onChange={(v) => setValue(f.name, v)}
          />
        ))}
      </div>
      {sent ? (
        <p className="mt-3 mb-0 text-xs font-medium text-muted">
          Sent to Aryama
        </p>
      ) : mode === 'expired' ? null : (
        <div className="mt-3.5 flex flex-wrap items-center gap-3">
          <button
            type="submit"
            disabled={disabled}
            className="rounded-bench bg-accent px-4 py-2 text-xs font-medium text-accent-ink transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-45"
          >
            {model.submit || 'Submit'}
          </button>
          {missing.length ? (
            <span role="alert" className="text-xs font-medium text-warning">
              {errorText || 'Fill in the required fields'}
            </span>
          ) : null}
        </div>
      )}
    </form>
  );
}

export const FormBlock = ({ model, source, streaming, interaction }) => {
  const fields = model.fields || [];
  const { mode = 'locked', reply = null, onReply, storageKey = null } = interaction || {};
  const sent = reply !== null;
  const enabled = !sent && mode === 'open' && !streaming;
  // Kept here so the inline copy and the EXPAND copy share what was typed.
  const [draft, setDraft] = useState(() => readDraft(storageKey));
  const [missing, setMissing] = useState([]);
  const [errorText, setErrorText] = useState('');
  const values = sent ? parseFormReply(reply, fields) : draft || initialFormValues(fields);

  const setValue = (name, value) => {
    const next = { ...values, [name]: value };
    setDraft(next);
    writeDraft(storageKey, next);
    setMissing((m) => m.filter((n) => n !== name));
  };

  const submit = (formEl) => {
    if (!enabled) return;
    const absent = missingFields(fields, values).map((f) => f.name);
    if (absent.length) {
      setMissing(absent);
      setErrorText('Fill in the required fields');
      formEl?.querySelector(`[data-field="${absent[0]}"]`)?.focus();
      return;
    }
    const malformed = formatInvalidFields(fields, values).map((f) => f.name);
    if (malformed.length) {
      setMissing(malformed);
      setErrorText('Enter a valid email or URL');
      formEl?.querySelector(`[data-field="${malformed[0]}"]`)?.focus();
      return;
    }
    setMissing([]);
    setErrorText('');
    writeDraft(storageKey, null);
    onReply?.(formReplyText(model, values));
  };

  const status = sent
    ? 'sent'
    : mode === 'expired'
      ? 'expired'
      : fields.length
        ? `${fields.length} ${fields.length === 1 ? 'field' : 'fields'}`
        : undefined;

  return (
    <BlockFrame
      kind="form"
      title={model.title}
      status={status}
      source={source}
      origin="model"
      streaming={streaming}
      empty={fields.length === 0}
    >
      {fields.length ? (
        <FormBody
          model={model}
          values={values}
          setValue={setValue}
          missing={missing}
          errorText={errorText}
          disabled={!enabled}
          sent={sent}
          mode={mode}
          onSubmit={submit}
        />
      ) : (
        <p className="py-2 text-xs text-muted">No fields.</p>
      )}
    </BlockFrame>
  );
};
