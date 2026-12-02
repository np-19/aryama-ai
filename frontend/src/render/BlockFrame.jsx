import { useState } from 'react';
import { X } from 'lucide-react';
import { Modal } from '../components/ui/Modal';
import { cn } from '../lib/cn';
import { IconButton } from '../components/ui/IconButton';
import { Button } from '../components/ui/Button';

// Ledger chrome around every rich block: kind label + title + status, actions,
// the content. The raw text only shows when a block fails to render. The kind colour (--k) comes from
// `data-kind` in index.css (chart/sources c1, compare c2, timeline c3, stats c4,
// steps c5, choices/form accent).
//
// Props:
//   kind, title, status, statusTone ('muted' | 'warn')
//   label     text for the kind label (default: the kind); a ui block shows none without it
//   actions   [{id, label, onClick, pressed}]  block-specific actions (TABLE/CHART …)
//   source    the fence text, shown only as the fallback when rendering fails
//   origin    'model' | 'app'
//   expandable shows EXPAND (opt-in: only where a bigger view shows more)
//   bare      no hover actions at all; only `toggle` shows
//   streaming hides actions, status reads "streaming" (or `liveStatus` when given)
//   liveStatus status shown while streaming instead of "streaming" ('' shows none)
//   toggle    {label, onClick, pressed} one action that is always visible, even on
//             touch screens and while streaming (STEPS/HIDE); left out when expanded
//   empty     with streaming, shows a one-line placeholder instead of children
//   emptyText that placeholder (default "Waiting for rows…")
//   error     render the source view with "Could not render this block"
//   children  the block body (rendered again inside the EXPAND modal)
// Blocks have no COPY or SOURCE action: the raw text is just code to the user.

const ORIGIN_LABEL = {
  model: 'Written by the model',
  app: 'Built by the app from a tool event. The model never writes this.'
};

const canHover = () =>
  typeof window === 'undefined' || !window.matchMedia
    ? true
    : !window.matchMedia('(hover: none)').matches;

export const ActionButton = ({ label, onClick, pressed }) => (
  <Button
    variant="ghost"
    size="mini"
    mono
    onClick={onClick}
    aria-pressed={pressed === undefined ? undefined : Boolean(pressed)}
  >
    {label}
  </Button>
);

export const SourcePanel = ({ source, origin = 'model', note }) => (
  <pre
    data-testid="block-source"
    className="mt-2.5 max-h-[340px] overflow-auto bg-code-bg px-3 py-2.5 font-mono text-block leading-[1.6] whitespace-pre text-code-ink"
  >
    <span className="mb-1.5 block whitespace-normal text-code-muted">
      {note ? `${note} · ` : ''}
      {ORIGIN_LABEL[origin] || ORIGIN_LABEL.model}
    </span>
    {source}
  </pre>
);

const FrameBody = ({
  kind,
  label,
  title,
  status,
  statusTone,
  actions,
  source,
  origin,
  expandable,
  bare,
  streaming,
  liveStatus,
  toggle,
  empty,
  emptyText,
  error,
  errorNote,
  expanded,
  onExpand,
  onClose,
  children
}) => {
  const [revealed, setRevealed] = useState(false);
  const shownStatus = streaming ? (liveStatus ?? 'streaming') : error ? 'error' : status;
  const tone = error ? 'warn' : statusTone;
  const kindText = label || (kind === 'ui' ? null : kind);

  const allActions = streaming || bare
    ? []
    : [
        ...(error ? [] : actions || []),
        ...(expanded || error || !expandable || !onExpand
          ? []
          : [{ id: 'expand', label: 'Expand', onClick: onExpand }])
      ];

  // Touch devices have no hover: tapping the header reveals the actions.
  const onHeaderClick = (event) => {
    if (expanded || event.target.closest('button')) return;
    if (!canHover()) setRevealed((v) => !v);
  };

  return (
    <section
      data-kind={kind}
      data-origin={origin}
      data-streaming={streaming ? 'true' : undefined}
      className={cn('ledger-block group/blk', expanded && 'ledger-block--expanded')}
    >
      <header onClick={onHeaderClick} className="pt-1 pb-1.5">
        <div className="flex min-h-[28px] items-center justify-between gap-2.5">
          <div className="flex min-w-0 items-baseline gap-2.5 font-mono text-caption">
            {kindText ? (
              <span className="ledger-kind shrink-0 uppercase tracking-[0.14em]">{kindText}</span>
            ) : null}
            {origin === 'app' && title ? <span className="truncate text-ink">{title}</span> : null}
            {shownStatus ? (
              <span
                data-testid="block-status"
                className={cn('shrink-0', tone === 'warn' ? 'text-warning' : 'text-note')}
              >
                {shownStatus}
              </span>
            ) : null}
          </div>
          <div className="-mr-1.5 flex shrink-0 items-center">
            {allActions.length > 0 || expanded ? (
              <div
                data-testid="block-actions"
                data-revealed={revealed ? 'true' : undefined}
                className={cn(
                  'flex shrink-0 items-center transition-opacity',
                  expanded || revealed
                    ? 'opacity-100'
                    : // On touch screens they also leave the layout so titles get the full width.
                      'opacity-0 group-focus-within/blk:opacity-100 group-hover/blk:opacity-100 [@media(hover:none)]:hidden'
                )}
              >
                {allActions.map((action) => (
                  <ActionButton
                    key={action.id}
                    label={action.label}
                    onClick={action.onClick}
                    pressed={action.pressed}
                  />
                ))}
                {expanded && onClose ? (
                  <IconButton size="sm"
                    onClick={onClose}
                    label="Close"
        className="ml-1"
                  >
                    <X />
                  </IconButton>
                ) : null}
              </div>
            ) : null}
            {toggle && !expanded && !error ? (
              <div className="shrink-0" data-testid="block-toggle">
                <ActionButton
                  label={toggle.label}
                  onClick={toggle.onClick}
                  pressed={toggle.pressed}
                />
              </div>
            ) : null}
          </div>
        </div>
        {title && origin !== 'app' ? (
          <h3 className="m-0 pb-1 text-field leading-snug font-medium break-words text-ink">
            {title}
          </h3>
        ) : null}
      </header>

      {error ? null : streaming && empty ? (
        <p className="py-[18px] font-mono text-block text-note">{emptyText || 'Waiting for rows…'}</p>
      ) : (
        <div className="min-w-0">{children}</div>
      )}

      {error ? (
        <SourcePanel
          source={source}
          origin={origin}
          note={error ? (errorNote || 'Could not render this block') : undefined}
        />
      ) : null}
    </section>
  );
};

export const BlockFrame = (props) => {
  const [open, setOpen] = useState(false);
  const { kind, title } = props;

  return (
    <>
      <FrameBody {...props} onExpand={() => setOpen(true)} />
      {open ? (
        <Modal
          open={open}
          onClose={() => setOpen(false)}
          ariaLabel={`${props.label || kind}${title ? `: ${title}` : ''}`}
          className="max-w-5xl px-5 pt-3 pb-5"
        >
          <FrameBody {...props} expanded onClose={() => setOpen(false)} />
        </Modal>
      ) : null}
    </>
  );
};
