import { useState } from 'react';
import { BlockFrame } from '../BlockFrame';
import { choicesReplyText, pickedLabels } from '../replies';
import { cn } from '../../lib/cn';

// ```choices — options as buttons; picking one sends it as the user's next turn.
// `multi` → checkboxes + a SEND button. Once answered the picked options are
// marked PICKED (--pick-tint) and the rest disabled.
//
// interaction = {mode: 'open'|'locked'|'expired', reply, onReply(text)} from
// MessageContent. `reply` is the text of the user turn that answered this block.

const STATUS = { open: 'waiting for you', expired: 'expired' };

const optionClass = (picked) =>
  cn(
    'flex w-full items-baseline justify-between gap-3 border px-3 py-2 text-left text-body transition-colors',
    picked
      ? 'border-accent bg-pick-tint text-ink'
      : 'border-line bg-raised text-ink enabled:hover:border-accent has-[input:enabled]:hover:border-accent',
    !picked && 'disabled:opacity-55 has-[input:disabled]:opacity-55'
  );

const PickedTag = () => (
  <span className="shrink-0 font-mono text-caption tracking-[0.1em] text-accent uppercase">
    Picked
  </span>
);

export const ChoicesBlock = ({ model, source, streaming, interaction }) => {
  const options = model.options || [];
  const { mode = 'locked', reply = null, onReply } = interaction || {};
  const answered = reply !== null;
  const picked = answered ? pickedLabels(reply, options) : [];
  const enabled = !answered && mode === 'open' && !streaming;
  // Lives here, not in the body, so the EXPAND copy shares the selection.
  const [selected, setSelected] = useState([]);

  const send = (labels) => {
    if (!enabled || !labels.length) return;
    onReply?.(choicesReplyText(labels));
  };

  const toggle = (label) =>
    setSelected((prev) =>
      prev.includes(label) ? prev.filter((l) => l !== label) : [...prev, label]
    );

  return (
    <BlockFrame
      kind="choices"
      status={answered ? 'answered' : STATUS[mode]}
      source={source}
      origin="model"
      streaming={streaming}
      empty={options.length === 0}
    >
      {model.question ? (
        <p className="mt-0 mb-2 text-body font-medium text-ink">{model.question}</p>
      ) : null}
      {options.length === 0 ? (
        <p className="py-2 font-mono text-[12px] text-faint">No options.</p>
      ) : model.multi ? (
        <div className="grid gap-1.5" role="group" aria-label={model.question || 'Options'}>
          {options.map((o, i) => {
            const isPicked = picked.includes(o.label);
            return (
              <label key={i} className={cn(optionClass(isPicked), enabled && 'cursor-pointer')}>
                <span className="flex min-w-0 items-baseline gap-2.5">
                  <input
                    type="checkbox"
                    className="translate-y-px accent-[var(--accent)]"
                    checked={answered ? isPicked : selected.includes(o.label)}
                    disabled={!enabled}
                    onChange={() => toggle(o.label)}
                  />
                  <span className="min-w-0 break-words">{o.label}</span>
                </span>
                {isPicked ? (
                  <PickedTag />
                ) : o.description ? (
                  <span className="text-[13px] text-muted">{o.description}</span>
                ) : null}
              </label>
            );
          })}
          {answered || mode === 'expired' ? null : (
            <div className="mt-1.5 flex items-center gap-3">
              <button
                type="button"
                disabled={!enabled || selected.length === 0}
                onClick={() => send(options.map((o) => o.label).filter((l) => selected.includes(l)))}
                className="border border-accent bg-accent px-3 py-[7px] font-mono text-caption tracking-[0.1em] text-accent-ink uppercase hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-45"
              >
                Send
              </button>
              <span className="font-mono text-caption text-faint">
                {selected.length ? `${selected.length} selected` : 'Select one or more'}
              </span>
            </div>
          )}
        </div>
      ) : (
        <div className="grid gap-1.5">
          {options.map((o, i) => {
            const isPicked = picked.includes(o.label);
            return (
              <button
                key={i}
                type="button"
                disabled={!enabled}
                aria-pressed={answered ? isPicked : undefined}
                onClick={() => send([o.label])}
                className={optionClass(isPicked)}
              >
                <span className="min-w-0 break-words">{o.label}</span>
                {isPicked ? (
                  <PickedTag />
                ) : o.description ? (
                  <span className="text-[13px] text-muted">{o.description}</span>
                ) : null}
              </button>
            );
          })}
        </div>
      )}
    </BlockFrame>
  );
};
