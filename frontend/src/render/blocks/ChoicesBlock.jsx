import { useState } from 'react';
import { ArrowRight, Check } from 'lucide-react';
import { BlockFrame } from '../BlockFrame';
import { choicesReplyText, pickedLabels } from '../replies';
import { cn } from '../../lib/cn';
import { InlineText } from './InlineText';

// ```choices — options as buttons; picking one sends it as the user's next turn.
// `multi` → checkboxes + a SEND button. Once answered the picked options are
// marked PICKED (--pick-tint) and the rest disabled. Options are hairline rows,
// not boxed cards, so the block stays part of the answer like the other kinds.
//
// interaction = {mode: 'open'|'locked'|'expired', reply, onReply(text)} from
// MessageContent. `reply` is the text of the user turn that answered this block.

const STATUS = { open: 'waiting for you', expired: 'expired' };

const optionClass = (picked) =>
  cn(
    'group/opt flex w-full items-center justify-between gap-3 px-2.5 py-2.5 text-left transition-colors focus-visible:outline-1 focus-visible:-outline-offset-1 focus-visible:outline-accent',
    picked
      ? 'bg-pick-tint text-ink'
      : 'text-ink enabled:hover:bg-hover has-[input:enabled]:hover:bg-hover',
    !picked && 'disabled:opacity-55 has-[input:disabled]:opacity-55'
  );

const LIST = 'grid divide-y divide-line border-y border-line';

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
  const customAnswer = answered && picked.length === 0 && reply.trim() ? reply.trim() : '';
  const enabled = !answered && mode === 'open' && !streaming;
  // Lives here, not in the body, so the EXPAND copy shares the selection.
  const [selectedIndices, setSelectedIndices] = useState([]);
  const [otherOpen, setOtherOpen] = useState(false);
  const [otherText, setOtherText] = useState('');

  const send = (labels) => {
    if (!enabled || !labels.length) return;
    onReply?.(choicesReplyText(labels));
  };

  const sendOther = () => {
    const trimmed = otherText.trim();
    if (!enabled || !trimmed) return;
    onReply?.(trimmed);
  };

  const toggle = (index) =>
    setSelectedIndices((prev) =>
      prev.includes(index) ? prev.filter((idx) => idx !== index) : [...prev, index]
    );

  const otherSection = enabled ? (
    otherOpen ? (
      <div className="mt-2.5 flex items-center gap-1.5">
        <input
          type="text"
          autoFocus
          aria-label="Other answer"
          placeholder="Type your own answer…"
          value={otherText}
          onChange={(e) => setOtherText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              sendOther();
            } else if (e.key === 'Escape') {
              e.preventDefault();
              setOtherOpen(false);
            }
          }}
          className="min-w-0 flex-1 rounded-bench border border-line bg-raised px-2.5 py-1.5 text-field text-ink outline-none transition-colors placeholder:text-note focus:border-accent"
        />
        <button
          type="button"
          disabled={!otherText.trim()}
          onClick={sendOther}
          className="shrink-0 rounded-bench border border-accent bg-accent px-3 py-[7px] font-mono text-caption tracking-[0.1em] text-accent-ink uppercase hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-45"
        >
          Reply
        </button>
        <button
          type="button"
          onClick={() => setOtherOpen(false)}
          className="shrink-0 rounded-bench border border-line bg-raised px-2.5 py-[7px] font-mono text-caption tracking-[0.1em] text-muted uppercase hover:border-line-strong hover:text-ink"
        >
          Cancel
        </button>
      </div>
    ) : (
      <button
        type="button"
        data-testid="choices-other-toggle"
        onClick={() => setOtherOpen(true)}
        className="mt-2 justify-self-start font-mono text-caption tracking-[0.08em] text-muted uppercase transition-colors hover:text-ink"
      >
        Other…
      </button>
    )
  ) : null;

  const customRow = customAnswer ? (
    <div className={optionClass(true)}>
      <span className="min-w-0 text-body leading-snug font-medium break-words text-ink">
        <InlineText text={customAnswer} />
      </span>
      <PickedTag />
    </div>
  ) : null;

  return (
    <BlockFrame
      kind="choices"
      title={model.question ? <InlineText text={model.question} /> : undefined}
      status={answered ? 'answered' : STATUS[mode]}
      source={source}
      origin="model"
      streaming={streaming}
      empty={options.length === 0}
    >
      {options.length === 0 ? (
        <p className="py-2 font-mono text-block text-note">No options.</p>
      ) : model.multi ? (
        <div className="grid">
          <div className={LIST} role="group" aria-label={model.question || 'Options'}>
            {options.map((o, i) => {
              const isPicked = picked.includes(o.label);
              const checked = answered ? isPicked : selectedIndices.includes(i);
              return (
                <label key={i} className={cn(optionClass(isPicked), enabled && 'cursor-pointer')}>
                  <span className="flex min-w-0 items-start gap-2.5">
                    <span className="relative mt-0.5 inline-flex size-4 shrink-0 items-center justify-center">
                      <input
                        type="checkbox"
                        className="peer size-4 appearance-none rounded-bench border border-line-strong bg-raised transition-colors checked:border-accent checked:bg-accent focus-visible:outline-1 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:cursor-not-allowed"
                        checked={checked}
                        disabled={!enabled}
                        onChange={() => toggle(i)}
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
            {customRow}
          </div>
          {answered || mode === 'expired' ? null : (
            <div className="mt-2.5 flex items-center gap-3">
              <button
                type="button"
                disabled={!enabled || selectedIndices.length === 0}
                onClick={() =>
                  send(
                    options.filter((_, idx) => selectedIndices.includes(idx)).map((o) => o.label)
                  )
                }
                className="rounded-bench border border-accent bg-accent px-3 py-[7px] font-mono text-caption tracking-[0.1em] text-accent-ink uppercase hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-45"
              >
                Send
              </button>
              <span className="font-mono text-caption text-note">
                {selectedIndices.length
                  ? `${selectedIndices.length} selected`
                  : 'Select one or more'}
              </span>
            </div>
          )}
          {otherSection}
        </div>
      ) : (
        <div className="grid">
          <div className={LIST}>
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
            {customRow}
          </div>
          {otherSection}
        </div>
      )}
    </BlockFrame>
  );
};
