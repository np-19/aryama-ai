import { useState } from 'react';
import { ArrowRight, Check } from 'lucide-react';
import { BlockFrame } from '../BlockFrame';
import { choicesReplyText, pickedLabels } from '../replies';
import { cn } from '../../lib/cn';
import { InlineText } from './InlineText';

// ```choices — options as buttons; picking one sends it as the user's next turn.
// `multi` → checkboxes + a SEND button. Once answered the picked options are
// marked PICKED (--pick-tint) and the rest disabled.
//
// interaction = {mode: 'open'|'locked'|'expired', reply, onReply(text)} from
// MessageContent. `reply` is the text of the user turn that answered this block.

const STATUS = { open: 'waiting for you', expired: 'expired' };

const optionClass = (picked) =>
  cn(
    'group/opt flex w-full items-center justify-between gap-3 rounded-bench border px-3.5 py-2.5 text-left transition-colors',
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
        <p className="mt-0 mb-2.5 text-field leading-snug font-medium text-ink">
          <InlineText text={model.question} />
        </p>
      ) : null}
      {options.length === 0 ? (
        <p className="py-2 font-mono text-block text-note">No options.</p>
      ) : model.multi ? (
        <div className="grid gap-1.5" role="group" aria-label={model.question || 'Options'}>
          {options.map((o, i) => {
            const isPicked = picked.includes(o.label);
            const checked = answered ? isPicked : selected.includes(o.label);
            return (
              <label key={i} className={cn(optionClass(isPicked), enabled && 'cursor-pointer')}>
                <span className="flex min-w-0 items-start gap-2.5">
                  <span className="relative mt-0.5 inline-flex size-4 shrink-0 items-center justify-center">
                    <input
                      type="checkbox"
                      className="peer size-4 appearance-none rounded-bench border border-line-strong bg-raised transition-colors checked:border-accent checked:bg-accent focus-visible:outline-1 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:cursor-not-allowed"
                      checked={checked}
                      disabled={!enabled}
                      onChange={() => toggle(o.label)}
                    />
                    <Check
                      aria-hidden="true"
                      className="pointer-events-none absolute size-3 stroke-[2.5] text-accent-ink opacity-0 peer-checked:opacity-100"
                    />
                  </span>
                  <span className="flex min-w-0 flex-col gap-0.5">
                    <span className="min-w-0 text-body leading-snug font-medium break-words text-ink">
                      <InlineText text={o.label} />
                    </span>
                    {o.description ? (
                      <span className="text-aside leading-snug text-muted">
                        <InlineText text={o.description} />
                      </span>
                    ) : null}
                  </span>
                </span>
                {isPicked ? <PickedTag /> : null}
              </label>
            );
          })}
          {answered || mode === 'expired' ? null : (
            <div className="mt-1.5 flex items-center gap-3">
              <button
                type="button"
                disabled={!enabled || selected.length === 0}
                onClick={() => send(options.map((o) => o.label).filter((l) => selected.includes(l)))}
                className="rounded-bench border border-accent bg-accent px-3 py-[7px] font-mono text-caption tracking-[0.1em] text-accent-ink uppercase hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-45"
              >
                Send
              </button>
              <span className="font-mono text-caption text-note">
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
                <span className="flex min-w-0 flex-col gap-0.5">
                  <span className="min-w-0 text-body leading-snug font-medium break-words text-ink">
                    <InlineText text={o.label} />
                  </span>
                  {o.description ? (
                    <span className="text-aside leading-snug text-muted">
                      <InlineText text={o.description} />
                    </span>
                  ) : null}
                </span>
                {isPicked ? (
                  <PickedTag />
                ) : enabled ? (
                  <ArrowRight
                    aria-hidden="true"
                    className="size-3.5 shrink-0 text-note opacity-0 transition-all group-hover/opt:translate-x-0.5 group-hover/opt:text-accent group-hover/opt:opacity-100"
                  />
                ) : null}
              </button>
            );
          })}
        </div>
      )}
    </BlockFrame>
  );
};
