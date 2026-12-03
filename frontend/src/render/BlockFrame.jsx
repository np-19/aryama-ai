import { useState } from 'react';
import { Check, Copy, X } from 'lucide-react';
import { toast } from 'sonner';
import { Modal } from '../components/ui/Modal';
import { cn } from '../lib/cn';
import { IconButton } from '../components/ui/IconButton';
import { Button } from '../components/ui/Button';
import { BlockExpandedContext } from './blockContext';

// Chrome around every rich block: a rail in the kind's colour down the left,
// the title + status, hover actions, the content. The raw text only shows when a block fails to render. The kind colour (--k) comes from
// `data-kind` in index.css (chart/sources c1, compare c2, timeline c3, stats c4,
// steps c5, choices/form accent).
//
// Props:
//   kind, title (text or an inline node), status, statusTone ('muted' | 'warn')
//   label     shown as the heading only when there is no title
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

// Heavy kinds (layouts, tools, tables, charts, drawings, code) sit on a framed
// panel so they read as a block, not as part of the prose. Light kinds (stats,
// timeline, choices, steps, sources) keep the rail. `surface` overrides it.
const FRAMED_KINDS = [
  'ui',
  'app',
  'form',
  'compare',
  'chart',
  'diagram',
  'drawing',
  'diff',
  'files'
];

const ORIGIN_LABEL = {
  model: 'Written by the model',
  app: 'Built by the app from a tool event. The model never writes this.'
};

const canHover = () =>
  typeof window === 'undefined' || !window.matchMedia
    ? true
    : !window.matchMedia('(hover: none)').matches;

// A pressed action reads as ink text, not a filled chip, like every other block action.
export const ActionButton = ({ label, onClick, pressed }) => (
  <Button
    variant="ghost"
    size="mini"
    mono
    onClick={onClick}
    aria-pressed={pressed === undefined ? undefined : Boolean(pressed)}
    className="aria-pressed:bg-transparent! aria-pressed:hover:bg-hover!"
  >
    {label}
  </Button>
);

export const SourcePanel = ({ source, origin = 'model', note }) => {
  const [copied, setCopied] = useState(false);

  const copySource = async () => {
    try {
      await navigator.clipboard.writeText(source || '');
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      toast.error('Could not copy source.');
    }
  };

  return (
    <div
      data-testid="block-source"
      className="mt-2.5 overflow-hidden border border-code-line bg-code-bg"
    >
      <div className="flex items-center justify-between gap-2 border-b border-code-line bg-code-panel px-3 py-1.5 font-mono text-caption text-code-muted">
        <span className="min-w-0 truncate">
          {note ? `${note} · ` : ''}
          {ORIGIN_LABEL[origin] || ORIGIN_LABEL.model}
        </span>
        <Button variant="code" size="mini" mono onClick={copySource} className="-mr-1.5 shrink-0">
          {copied ? <Check className="size-3" /> : <Copy className="size-3" />}
          {copied ? 'Copied' : 'Copy'}
        </Button>
      </div>
      <pre className="m-0 max-h-[340px] overflow-auto px-3 py-2.5 font-mono text-block leading-[1.6] whitespace-pre text-code-ink">
        {source}
      </pre>
    </div>
  );
};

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
  suspended,
  onExpand,
  onClose,
  surface,
  children
}) => {
  const [revealed, setRevealed] = useState(false);
  const shownStatus = streaming ? (liveStatus ?? 'streaming') : error ? 'error' : status;
  const tone = error ? 'warn' : statusTone;
  // No kind label (CHART, TABLE…): the block reads as part of the answer.
  // A model-picked label stands in only when there is no title.
  const heading = title || label || null;

  const allActions =
    streaming || bare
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
      data-surface={surface ?? (FRAMED_KINDS.includes(kind) ? 'framed' : 'rail')}
      className={cn('ledger-block group/blk', expanded && 'ledger-block--expanded')}
    >
      <header
        onClick={onHeaderClick}
        className="ledger-head flex min-h-[26px] items-start justify-between gap-2.5 pb-1.5"
      >
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
          {heading ? (
            <h3 className="m-0 text-field leading-snug font-medium break-words text-ink">
              {heading}
            </h3>
          ) : null}
          {shownStatus ? (
            <span
              data-testid="block-status"
              className={cn(
                'shrink-0 font-mono text-caption',
                tone === 'warn' ? 'text-warning' : 'text-note'
              )}
            >
              {shownStatus}
            </span>
          ) : null}
        </div>
        <div className="-mr-1.5 -mt-0.5 flex shrink-0 items-center">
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
                <IconButton size="sm" onClick={onClose} label="Close" className="ml-1">
                  <X />
                </IconButton>
              ) : null}
            </div>
          ) : null}
          {allActions.length > 0 && !expanded && !revealed ? (
            <Button
              variant="ghost"
              size="mini"
              mono
              aria-label="Show actions"
              onClick={() => setRevealed(true)}
              className="hidden [@media(hover:none)]:inline-flex"
            >
              ⋯
            </Button>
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
      </header>

      <div className="ledger-content min-w-0">
        {error ? null : streaming && empty ? (
          // Sized per kind in index.css, so the block doesn't jump when its content arrives.
          <p data-placeholder="" className="block-placeholder py-2 font-mono text-block text-note">
            {emptyText || 'Waiting for rows…'}
          </p>
        ) : suspended ? (
          <p className="py-2 font-mono text-block text-note">Open in expanded view…</p>
        ) : (
          <BlockExpandedContext.Provider value={Boolean(expanded)}>
            <div className={cn('min-w-0', !expanded && 'block-body')}>{children}</div>
          </BlockExpandedContext.Provider>
        )}

        {error ? (
          <SourcePanel
            source={source}
            origin={origin}
            note={error ? errorNote || 'Could not render this block' : undefined}
          />
        ) : null}
      </div>
    </section>
  );
};

export const BlockFrame = (props) => {
  const [open, setOpen] = useState(false);
  const { kind, title, suspendInlineWhenExpanded = false } = props;

  return (
    <>
      <FrameBody
        {...props}
        suspended={open && suspendInlineWhenExpanded}
        onExpand={() => setOpen(true)}
      />
      {open ? (
        <Modal
          open={open}
          onClose={() => setOpen(false)}
          ariaLabel={`${props.label || kind}${typeof title === 'string' && title ? `: ${title}` : ''}`}
          className="max-w-5xl px-5 pt-3 pb-5"
        >
          <FrameBody {...props} expanded onClose={() => setOpen(false)} />
        </Modal>
      ) : null}
    </>
  );
};
