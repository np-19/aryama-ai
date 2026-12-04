import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Check, ChevronDown, Copy, Maximize2, MoreHorizontal, X } from 'lucide-react';
import { toast } from 'sonner';
import { Modal } from '../components/ui/Modal';
import { PlainButton } from '../components/ui/ListRow';
import { useDismiss } from '../hooks/useDismiss';
import { cn } from '../lib/cn';
import { BlockExpandedContext } from './blockContext';

// Chrome around every rich block: a unified soft card, the title + status,
// always-visible header controls (view switch, ⋯ overflow menu, Expand), and
// the content. The raw text only shows when a block fails to render.
//
// Props:
//   kind, title (text or an inline node), status, statusTone ('muted' | 'warn')
//   label     shown as the heading only when there is no title
//   segmented {value, options:[{value,label}], onChange, ariaLabel} switch
//   actions   [{id, label, icon, onClick, pressed, items}] overflow menu items
//   source    the fence text, shown only as the fallback when rendering fails
//   origin    'model' | 'app'
//   expandable shows Expand (opt-in: only where a bigger view shows more)
//   bare      no header actions at all; only `toggle` shows
//   streaming hides actions, status reads "streaming" (or `liveStatus` when given)
//   liveStatus status shown while streaming instead of "streaming" ('' shows none)
//   toggle    {label, onClick, pressed} one action that is always visible, even on
//             touch screens and while streaming (Steps/Hide); left out when expanded
//   empty     with streaming, shows a one-line placeholder instead of children
//   emptyText that placeholder (default "Waiting for rows…")
//   error     render the source view with "Could not render this block"
//   children  the block body (rendered again inside the Expand modal)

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

const BlockIconButton = ({ label, title, pressed, onClick, className, children, ...props }) => (
  <PlainButton
    aria-label={label}
    title={title ?? label}
    aria-pressed={pressed === undefined ? undefined : Boolean(pressed)}
    onClick={onClick}
    className={cn(
      'inline-flex size-7 shrink-0 items-center justify-center rounded-bench text-muted transition-colors hover:bg-hover hover:text-ink aria-pressed:bg-(--block-pill-bg) aria-pressed:text-ink focus-visible:outline-1 focus-visible:outline-accent disabled:pointer-events-none disabled:opacity-40 [&>svg]:size-3.5',
      className
    )}
    {...props}
  >
    {children}
  </PlainButton>
);

const BlockOverflowMenu = ({ items }) => {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  const menuRef = useRef(null);

  const close = useCallback(() => setOpen(false), []);
  useDismiss(ref, open, close);

  useEffect(() => {
    if (!open) return;
    menuRef.current?.querySelector('[role="menuitem"]')?.focus();
  }, [open]);

  const handleMenuKeyDown = (event) => {
    const menuItems = Array.from(menuRef.current?.querySelectorAll('[role="menuitem"]') || []);
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      ref.current?.querySelector('button')?.focus();
      return;
    }
    if (!menuItems.length) return;
    const index = menuItems.indexOf(document.activeElement);
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      menuItems[(index + 1) % menuItems.length]?.focus();
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      menuItems[(index - 1 + menuItems.length) % menuItems.length]?.focus();
    } else if (event.key === 'Home') {
      event.preventDefault();
      menuItems[0]?.focus();
    } else if (event.key === 'End') {
      event.preventDefault();
      menuItems[menuItems.length - 1]?.focus();
    }
  };

  return (
    <span ref={ref} className="relative inline-flex">
      <BlockIconButton
        label="More actions"
        title="More actions"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <MoreHorizontal />
      </BlockIconButton>
      {open ? (
        <div
          ref={menuRef}
          role="menu"
          aria-label="More actions"
          onKeyDown={handleMenuKeyDown}
          className="absolute right-0 top-full z-50 mt-1.5 min-w-[11rem] rounded-bench border border-(--block-border) bg-(--block-menu-bg) p-1 shadow-md"
        >
          {items.map((item) => (
            <PlainButton
              key={item.id}
              role="menuitem"
              onClick={() => {
                setOpen(false);
                item.onClick?.();
              }}
              className="flex w-full items-center gap-2 rounded-bench px-2.5 py-1.5 text-left text-xs font-medium text-ink transition-colors hover:bg-hover [&>svg]:size-3.5 [&>svg]:shrink-0 [&>svg]:text-muted"
            >
              {item.icon || null}
              <span className="flex-1 truncate">{item.label}</span>
              {item.pressed ? (
                <Check className="size-3.5 shrink-0 text-accent" aria-hidden="true" />
              ) : null}
            </PlainButton>
          ))}
        </div>
      ) : null}
    </span>
  );
};

export const BlockSegmentedSwitch = ({ value, options = [], onChange, ariaLabel, className }) => (
  <div
    role="group"
    aria-label={ariaLabel}
    className={cn('inline-flex items-center rounded-bench bg-(--block-pill-bg) p-0.5', className)}
  >
    {options.map((opt) => {
      const active = opt.value === value;
      return (
        <PlainButton
          key={opt.value}
          aria-pressed={active}
          onClick={() => onChange(opt.value)}
          className={cn(
            'rounded-bench px-2.5 py-1 text-xs leading-none font-medium transition-colors',
            active
              ? 'bg-(--block-pill-active) text-ink shadow-[0_1px_2px_rgb(0_0_0/0.06)]'
              : 'text-muted hover:text-ink'
          )}
        >
          {opt.label}
        </PlainButton>
      );
    })}
  </div>
);

export const ActionButton = ({ label, onClick, pressed }) => (
  <PlainButton
    onClick={onClick}
    aria-pressed={pressed === undefined ? undefined : Boolean(pressed)}
    className="inline-flex items-center rounded-bench px-2.5 py-1 text-xs font-medium text-muted transition-colors hover:bg-hover hover:text-ink aria-pressed:bg-(--block-pill-bg) aria-pressed:text-ink"
  >
    {label}
  </PlainButton>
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
      className="mt-2.5 overflow-hidden rounded-bench border border-code-line/80 bg-code-bg"
    >
      <div className="flex items-center justify-between gap-2 border-b border-code-line/80 bg-code-panel px-3.5 py-2 text-xs text-code-muted">
        <span className="min-w-0 truncate">
          {note ? `${note} · ` : ''}
          {ORIGIN_LABEL[origin] || ORIGIN_LABEL.model}
        </span>
        <BlockIconButton
          label={copied ? 'Copied' : 'Copy'}
          onClick={copySource}
          className="-mr-1 shrink-0 text-code-muted hover:text-code-ink"
        >
          {copied ? <Check /> : <Copy />}
        </BlockIconButton>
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
  segmented = null,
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
  expandButtonRef,
  onExpand,
  onClose,
  surface,
  children
}) => {
  const shownStatus = streaming ? (liveStatus ?? 'streaming') : error ? 'error' : status;
  const tone = error ? 'warn' : statusTone;
  const heading = title || label || null;

  const activeSegmented = streaming || bare || error || (segmented?.expandedOnly && !expanded)
    ? null
    : segmented;
  const overflowItems =
    streaming || bare || error
      ? []
      : (actions || []).flatMap((a) => (a.items?.length ? a.items : [a]));
  const showExpand = Boolean(!streaming && !bare && !expanded && !error && expandable && onExpand);
  const hasHeaderActions =
    Boolean(activeSegmented) || overflowItems.length > 0 || showExpand || expanded;
  const showToggle = Boolean(toggle && !expanded && !error);
  const showHeader = Boolean(heading || shownStatus || hasHeaderActions || showToggle);

  return (
    <section
      data-kind={kind}
      data-origin={origin}
      data-streaming={streaming ? 'true' : undefined}
      data-surface={surface ?? (FRAMED_KINDS.includes(kind) ? 'framed' : 'rail')}
      className={cn('ledger-block group/blk', expanded && 'ledger-block--expanded')}
    >
      {showHeader ? (
        <header className="ledger-head flex items-center justify-between gap-3">
          <div className="flex min-w-0 flex-col gap-0.5">
            {heading ? (
              <h3 className="m-0 text-[15px] leading-snug font-semibold tracking-[-0.01em] break-words text-ink">
                {heading}
              </h3>
            ) : null}
            {shownStatus ? (
              <span
                data-testid="block-status"
                className={cn(
                  'text-xs leading-snug font-normal',
                  tone === 'warn' ? 'text-warning' : 'text-muted'
                )}
              >
                {shownStatus}
              </span>
            ) : null}
          </div>
          <div className="-mr-1 flex shrink-0 items-center gap-1">
            {hasHeaderActions ? (
              <div data-testid="block-actions" className="flex shrink-0 items-center gap-1">
                {activeSegmented ? <BlockSegmentedSwitch {...activeSegmented} /> : null}
                {overflowItems.length > 0 ? <BlockOverflowMenu items={overflowItems} /> : null}
                {showExpand || (expanded && onClose) ? (
                  <BlockIconButton
                    ref={expandButtonRef}
                    label={expanded ? 'Close' : 'Expand'}
                    onClick={expanded ? onClose : onExpand}
                    className={expanded ? 'ml-0.5' : undefined}
                  >
                    {expanded ? <X /> : <Maximize2 />}
                  </BlockIconButton>
                ) : null}
              </div>
            ) : null}
            {showToggle ? (
              <div className="shrink-0" data-testid="block-toggle">
                <PlainButton
                  onClick={toggle.onClick}
                  aria-pressed={toggle.pressed === undefined ? undefined : Boolean(toggle.pressed)}
                  className="inline-flex items-center gap-1 rounded-bench px-2.5 py-1 text-xs font-medium text-muted transition-colors hover:bg-hover hover:text-ink"
                >
                  {toggle.label}
                  <ChevronDown
                    className={cn('size-3.5 transition-transform', toggle.pressed && 'rotate-180')}
                    aria-hidden="true"
                  />
                </PlainButton>
              </div>
            ) : null}
          </div>
        </header>
      ) : null}

      <div className="ledger-content min-w-0">
        {error ? null : streaming && empty ? (
          // Sized per kind in index.css, so the block doesn't jump when its content arrives.
          <p data-placeholder="" className="block-placeholder py-2 font-mono text-block text-note">
            {emptyText || 'Waiting for rows…'}
          </p>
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

// The browser promotes the same element to the top layer. Moving an iframe to
// a different DOM parent, even with the same srcdoc, would restart its document.
const PersistentBlockFrame = ({ ariaLabel, ...props }) => {
  const [inlineHeight, setInlineHeight] = useState(null);
  const open = inlineHeight !== null;
  const dialogRef = useRef(null);
  const toggleRef = useRef(null);
  const restoreFocus = useRef(false);

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (open && !dialog.open) {
      dialog.showModal();
      toggleRef.current?.focus({ preventScroll: true });
      restoreFocus.current = true;
    } else if (!open && restoreFocus.current) {
      if (dialog.open) dialog.close();
      (toggleRef.current || dialog.querySelector('button'))?.focus({ preventScroll: true });
      restoreFocus.current = false;
    }
  }, [open]);

  const close = () => setInlineHeight(null);
  return (
    <>
      {open ? <div aria-hidden="true" className="my-(--flow-block)" style={{ height: inlineHeight }} /> : null}
      <dialog
        ref={dialogRef}
        role={open ? undefined : 'presentation'}
        aria-label={open ? ariaLabel : undefined}
        style={open ? undefined : { display: 'contents' }}
        onClose={(event) => { if (!event.currentTarget.open) close(); }}
        onClick={(event) => {
          if (!open || event.target !== event.currentTarget) return;
          const { left, right, top, bottom } = event.currentTarget.getBoundingClientRect();
          const { clientX, clientY } = event;
          if (clientX < left || clientX > right || clientY < top || clientY > bottom) close();
        }}
        className={
          open
            ? 'fixed inset-0 m-auto max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-5xl overflow-auto border border-line-strong bg-panel px-6 pt-4 pb-6 text-ink backdrop:bg-scrim'
            : undefined
        }
      >
        <FrameBody
          {...props}
          expanded={open}
          expandButtonRef={toggleRef}
          onExpand={() => setInlineHeight(dialogRef.current.firstElementChild.getBoundingClientRect().height)}
          onClose={close}
        />
      </dialog>
    </>
  );
};

// Stateless blocks keep their inline preview visible behind the expanded modal.
const ExpandableBlockFrame = ({ ariaLabel, ...props }) => {
  const [open, setOpen] = useState(false);
  return (
    <>
      <FrameBody {...props} onExpand={() => setOpen(true)} />
      {open ? (
        <Modal
          open={open}
          onClose={() => setOpen(false)}
          ariaLabel={ariaLabel}
          className="max-w-5xl px-6 pt-4 pb-6"
        >
          <FrameBody {...props} expanded onClose={() => setOpen(false)} />
        </Modal>
      ) : null}
    </>
  );
};

export const BlockFrame = ({ preserveOnExpand = false, ...props }) => {
  const { kind, label, title } = props;
  const Frame = preserveOnExpand ? PersistentBlockFrame : ExpandableBlockFrame;
  return (
    <Frame
      {...props}
      ariaLabel={`${label || kind}${typeof title === 'string' && title ? `: ${title}` : ''}`}
    />
  );
};
