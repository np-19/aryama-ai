import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, ChevronDown, Copy, MoreHorizontal } from 'lucide-react';
import { toast } from 'sonner';
import { PlainButton } from '../components/ui/ListRow';
import { useDismiss } from '../hooks/useDismiss';
import { cn } from '../lib/cn';

// Chrome around every rich block: a unified soft card, the title + status,
// inline controls (view switch and overflow menu), and
// the content. The raw text only shows when a block fails to render.
//
// Props:
//   kind, title (text or an inline node), status, statusTone ('muted' | 'warn')
//   label     shown as the heading only when there is no title
//   segmented {value, options:[{value,label}], onChange, ariaLabel} switch
//   actions   [{id, label, icon, onClick, pressed, items}] overflow menu items
//   source    the fence text, shown only as the fallback when rendering fails
//   origin    'model' | 'app'
//   bare      no header actions at all; only `toggle` shows
//   streaming hides actions, status reads "streaming" (or `liveStatus` when given)
//   liveStatus status shown while streaming instead of "streaming" ('' shows none)
//   toggle    {label, onClick, pressed} one action that is always visible, even on
//             touch screens and while streaming (Steps/Hide)
//   empty     with streaming, shows a one-line placeholder instead of children
//   emptyText that placeholder (default "Waiting for rows…")
//   error     render the source view with "Could not render this block"
//   children  the block body

const FRAMED_KINDS = ['app', 'diff', 'files'];
const CAPTION_KINDS = ['chart', 'diagram', 'drawing', 'timeline', 'compare', 'stats'];
const DIVIDED_KINDS = ['ui', 'form', 'choices'];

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

const BlockOverflowMenu = ({ items, above }) => {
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
          className={cn(
            'absolute right-0 z-50 min-w-[11rem] rounded-bench border border-(--block-border) bg-(--block-menu-bg) p-1 shadow-md',
            above ? 'bottom-full mb-1.5' : 'top-full mt-1.5'
          )}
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

export const BlockFrame = ({
  kind,
  label,
  title,
  status,
  statusTone,
  segmented = null,
  actions,
  source,
  origin,
  bare,
  streaming,
  liveStatus,
  toggle,
  empty,
  emptyText,
  error,
  errorNote,
  surface,
  children
}) => {
  const shownStatus = streaming ? (liveStatus ?? 'streaming') : error ? 'error' : status;
  const tone = error ? 'warn' : statusTone;
  const heading = title || label || null;

  const activeSegmented = streaming || bare || error
    ? null
    : segmented;
  const overflowItems =
    streaming || bare || error
      ? []
      : (actions || []).flatMap((a) => (a.items?.length ? a.items : [a]));
  const hasHeaderActions = Boolean(activeSegmented) || overflowItems.length > 0;
  const showToggle = Boolean(toggle && !error);
  const showHeader = Boolean(heading || shownStatus || hasHeaderActions || showToggle);

  const blockSurface = surface ?? (FRAMED_KINDS.includes(kind)
    ? 'framed'
    : DIVIDED_KINDS.includes(kind) ? 'divided' : 'inline');
  const caption = !error && CAPTION_KINDS.includes(kind);

  const blockHeading = showHeader ? (
    <header className={cn(
      'ledger-head flex items-center gap-x-3 gap-y-1 justify-between',
      caption && 'ledger-caption flex-wrap'
    )}>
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
            {overflowItems.length > 0 ? <BlockOverflowMenu items={overflowItems} above={caption} /> : null}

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
  ) : null;

  return (
    <section
      data-kind={kind}
      data-origin={origin}
      data-streaming={streaming ? 'true' : undefined}
      data-surface={blockSurface}
      className="ledger-block group/blk"
    >
      {!caption ? blockHeading : null}

      <div className="ledger-content min-w-0">
        {error ? null : streaming && empty ? (
          // Sized per kind in index.css, so the block doesn't jump when its content arrives.
          <p data-placeholder="" className="block-placeholder py-2 font-mono text-block text-note">
            {emptyText || 'Waiting for rows…'}
          </p>
        ) : (
          <div className="min-w-0 block-body">{children}</div>
        )}

        {error ? (
          <SourcePanel
            source={source}
            origin={origin}
            note={error ? errorNote || 'Could not render this block' : undefined}
          />
        ) : null}
      </div>
      {caption ? blockHeading : null}
    </section>
  );
};
