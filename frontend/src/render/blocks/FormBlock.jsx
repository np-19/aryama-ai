import { useId, useState } from 'react';
import { BlockFrame } from '../BlockFrame';
import { formReplyText, initialFormValues, missingFields, parseFormReply } from '../replies';
import { cn } from '../../lib/cn';

// ```form — fields per the grammar (text, textarea, number, select, radio,
// checkbox, date). Submitting checks required fields (focuses the first missing
// one), then sends `Form "<title>":` + `Label: value` lines as the user's next
// turn. After that the fields are disabled and the status reads "sent".
//
// interaction = {mode: 'open'|'locked'|'expired', reply, onReply(text)} from
// MessageContent; `reply` is the text of the user turn that answered it.

const LABEL = 'font-mono text-caption tracking-[0.08em] text-muted uppercase';
const INPUT =
  'w-full min-w-0 border border-line bg-raised px-2 py-1.5 text-[14px] text-ink outline-none focus:border-accent disabled:opacity-60 aria-invalid:border-warning';

const Req = () => (
  <span className="text-ink" aria-hidden="true">
    {' '}*
  </span>
);

function Field({ field, id, value, disabled, invalid, onChange }) {
  const { type, label, options = [], required, name } = field;
  const common = { 'data-field': name, disabled, 'aria-invalid': invalid || undefined };

  if (type === 'textarea') {
    return (
      <div className="flex min-w-0 flex-col gap-1 @[520px]:col-span-2">
        <label htmlFor={id} className={LABEL}>
          {label}
          {required ? <Req /> : null}
        </label>
        <textarea
          id={id}
          {...common}
          required={required}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className={cn(INPUT, 'min-h-[60px] resize-y')}
        />
      </div>
    );
  }

  if (type === 'select') {
    return (
      <div className="flex min-w-0 flex-col gap-1">
        <label htmlFor={id} className={LABEL}>
          {label}
          {required ? <Req /> : null}
        </label>
        <select
          id={id}
          {...common}
          required={required}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className={INPUT}
        >
          {value === '' ? <option value="">Choose…</option> : null}
          {options.map((o) => (
            <option key={o} value={o}>
              {o}
            </option>
          ))}
        </select>
      </div>
    );
  }

  if (type === 'radio' || (type === 'checkbox' && options.length)) {
    const multi = type === 'checkbox';
    return (
      <fieldset className="m-0 flex min-w-0 flex-col gap-1 border-0 p-0" aria-invalid={invalid || undefined}>
        <legend className={cn(LABEL, 'mb-1 p-0')}>
          {label}
          {required ? <Req /> : null}
        </legend>
        <div className="flex flex-wrap gap-x-3.5 gap-y-1 text-[14px] text-ink">
          {options.map((o, k) => (
            <label key={o} className="flex items-center gap-1.5">
              <input
                type={multi ? 'checkbox' : 'radio'}
                name={id}
                id={`${id}-${k}`}
                data-field={k === 0 ? name : undefined}
                disabled={disabled}
                className="accent-[var(--accent)]"
                checked={multi ? value.includes(o) : value === o}
                onChange={() =>
                  onChange(multi ? (value.includes(o) ? value.filter((v) => v !== o) : [...value, o]) : o)
                }
              />
              {o}
            </label>
          ))}
        </div>
      </fieldset>
    );
  }

  if (type === 'checkbox') {
    return (
      <div className="flex min-w-0 flex-col justify-end gap-1">
        <label className="flex items-center gap-1.5 py-1.5 text-[14px] text-ink">
          <input
            type="checkbox"
            id={id}
            {...common}
            className="accent-[var(--accent)]"
            checked={value === true}
            onChange={(e) => onChange(e.target.checked)}
          />
          {label}
          {required ? <Req /> : null}
        </label>
      </div>
    );
  }

  return (
    <div className="flex min-w-0 flex-col gap-1">
      <label htmlFor={id} className={LABEL}>
        {label}
        {required ? <Req /> : null}
      </label>
      <input
        id={id}
        type={type === 'number' || type === 'date' ? type : 'text'}
        {...common}
        required={required}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className={INPUT}
      />
    </div>
  );
}

// Rendered once inline and again in the EXPAND modal, so ids come from its own useId.
function FormBody({ model, values, setValue, missing, disabled, sent, mode, onSubmit }) {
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
        <p className="mt-0 mb-2.5 text-[13px] text-muted">{model.description}</p>
      ) : null}
      <div className="grid grid-cols-1 gap-x-3.5 gap-y-2.5 @[520px]:grid-cols-2">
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
        <p className="mt-3 mb-0 font-mono text-caption tracking-[0.1em] text-muted uppercase">
          Sent to Aryama
        </p>
      ) : mode === 'expired' ? null : (
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <button
            type="submit"
            disabled={disabled}
            className="border border-accent bg-accent px-3 py-[7px] font-mono text-caption tracking-[0.1em] text-accent-ink uppercase hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-45"
          >
            {model.submit || 'Submit'}
          </button>
          {missing.length ? (
            <span role="alert" className="font-mono text-caption text-warning">
              Fill in the required fields
            </span>
          ) : null}
        </div>
      )}
    </form>
  );
}

export const FormBlock = ({ model, source, streaming, interaction }) => {
  const fields = model.fields || [];
  const { mode = 'locked', reply = null, onReply } = interaction || {};
  const sent = reply !== null;
  const enabled = !sent && mode === 'open' && !streaming;
  // Kept here so the inline copy and the EXPAND copy share what was typed.
  const [draft, setDraft] = useState(null);
  const [missing, setMissing] = useState([]);
  const values = sent ? parseFormReply(reply, fields) : draft || initialFormValues(fields);

  const setValue = (name, value) => {
    setDraft({ ...values, [name]: value });
    setMissing((m) => m.filter((n) => n !== name));
  };

  const submit = (formEl) => {
    if (!enabled) return;
    const absent = missingFields(fields, values).map((f) => f.name);
    setMissing(absent);
    if (absent.length) {
      formEl?.querySelector(`[data-field="${absent[0]}"]`)?.focus();
      return;
    }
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
          disabled={!enabled}
          sent={sent}
          mode={mode}
          onSubmit={submit}
        />
      ) : (
        <p className="py-2 font-mono text-[12px] text-faint">No fields.</p>
      )}
    </BlockFrame>
  );
};
