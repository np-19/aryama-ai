import { type ButtonHTMLAttributes, type KeyboardEvent, forwardRef, useCallback, useEffect, useId, useRef, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { cn } from '../../lib/cn';
import { useFloatingDismiss } from '../../hooks/useFloating';
import { FloatingPanel } from './Floating';
import { MenuItem } from './Menu';

// The app's dropdown field, drawn by us instead of the OS so the list matches Menu.
// A combobox button that keeps focus while the list is open (aria-activedescendant),
// with the native keys: arrows, Home/End, Enter/Space, Escape, Tab, type to jump.
//
//   options:  strings or {value, label}
//   onChange: called with the chosen value (not an event)
//   variant:  "field" (the shared field look, sized by `size`) or "bare" (the caller's
//             className is the whole look, e.g. form blocks)

export const FIELD_LOOK =
  'ui-input-field w-full text-ink outline-none disabled:cursor-not-allowed disabled:opacity-50';
const STATE = '';
const INVALID = '';
const SIZES = {
  sm: 'h-7 px-2.5 text-small',
  md: 'h-9 px-3 text-small',
  lg: 'h-10 px-3 text-body'
} as const;

export type SelectSize = keyof typeof SIZES;
export type SelectVariant = 'field' | 'bare';

export interface SelectOption {
  value: string | number;
  label: string;
}

export interface SelectProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'value' | 'onChange'> {
  value?: string | number | null;
  onChange?: (value: string | number) => void;
  options?: ReadonlyArray<string | number | SelectOption>;
  placeholder?: string;
  size?: SelectSize;
  variant?: SelectVariant;
  invalid?: boolean;
  disabled?: boolean;
}

const normalize = (options: ReadonlyArray<string | number | SelectOption>): SelectOption[] =>
  options.map((o) => (o !== null && typeof o === 'object' ? o : { value: o, label: String(o) }));

export const Select = forwardRef<HTMLButtonElement, SelectProps>(function Select(
  {
    value,
    onChange,
    options = [],
    placeholder = 'Choose…',
    size = 'md',
    variant = 'field',
    invalid = false,
    disabled = false,
    className,
    ...props
  },
  ref
) {
  const items = normalize(options);
  const selectedIndex = items.findIndex((item) => String(item.value) === String(value ?? ''));
  const selected = selectedIndex >= 0 ? items[selectedIndex] : null;

  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const typed = useRef({ text: '', timer: 0 });
  const listId = useId();
  const optionId = (i: number) => `${listId}-${i}`;

  const setRefs = (node: HTMLButtonElement | null) => {
    triggerRef.current = node;
    if (typeof ref === 'function') ref(node);
    else if (ref) ref.current = node;
  };

  const close = useCallback(() => setOpen(false), []);
  useFloatingDismiss([triggerRef, panelRef], open, close);

  useEffect(() => () => window.clearTimeout(typed.current.timer), []);

  const show = () => {
    if (disabled || items.length === 0) return;
    setActive(selectedIndex >= 0 ? selectedIndex : 0);
    setOpen(true);
  };

  const choose = (i: number) => {
    const item = items[i];
    if (!item) return;
    setOpen(false);
    if (String(item.value) !== String(value ?? '')) onChange?.(item.value);
  };

  // Keep the highlighted option in view while arrowing or typing.
  useEffect(() => {
    if (!open || active < 0) return;
    document.getElementById(optionId(active))?.scrollIntoView?.({ block: 'nearest' });
    // optionId only depends on the stable listId
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, active]);

  // Type to jump, like a native select: repeated first letters cycle through matches.
  const typeahead = (char: string) => {
    const t = typed.current;
    window.clearTimeout(t.timer);
    t.text = t.text === char ? char : t.text + char;
    t.timer = window.setTimeout(() => {
      t.text = '';
    }, 600);
    const from = open ? active : selectedIndex;
    const start = t.text.length === 1 ? from + 1 : Math.max(from, 0);
    for (let k = 0; k < items.length; k += 1) {
      const i = (start + k) % items.length;
      if (items[i].label.toLowerCase().startsWith(t.text)) {
        if (open) setActive(i);
        else choose(i);
        return;
      }
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    const { key } = event;
    if (key.length === 1 && key !== ' ' && !event.metaKey && !event.ctrlKey && !event.altKey) {
      typeahead(key.toLowerCase());
      return;
    }
    if (!open) {
      if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(key)) {
        event.preventDefault();
        show();
      }
      return;
    }
    const last = items.length - 1;
    if (key === 'ArrowDown') setActive((i) => Math.min(last, i + 1));
    else if (key === 'ArrowUp') setActive((i) => Math.max(0, i - 1));
    else if (key === 'Home' || key === 'PageUp') setActive(0);
    else if (key === 'End' || key === 'PageDown') setActive(last);
    else if (key === 'Enter' || key === ' ') choose(active);
    else if (key === 'Tab') {
      setOpen(false);
      return;
    } else return;
    event.preventDefault();
  };

  return (
    <>
      <button
        ref={setRefs}
        type="button"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-activedescendant={open && active >= 0 ? optionId(active) : undefined}
        aria-invalid={invalid || undefined}
        disabled={disabled}
        onClick={() => (open ? setOpen(false) : show())}
        onKeyDown={onKeyDown}
        className={cn(
          'flex min-w-0 items-center gap-2 text-left',
          variant === 'bare' ? null : cn(FIELD_LOOK, invalid ? INVALID : STATE, SIZES[size] || SIZES.md),
          className
        )}
        {...props}
      >
        <span className={cn('ui-control-label min-w-0 flex-1 truncate', !selected && 'text-note')}>
          {selected ? selected.label : placeholder}
        </span>
        <ChevronDown
          aria-hidden="true"
          className={cn('size-3.5 shrink-0 text-muted transition-transform', open && 'rotate-180')}
        />
      </button>
      <FloatingPanel
        open={open}
        anchorRef={triggerRef}
        panelRef={panelRef}
        height={Math.min(items.length * 32 + 10, 280)}
        className="p-1"
      >
        <div
          id={listId}
          role="listbox"
          aria-label={props['aria-label']}
          className="max-h-[272px] min-h-0 overflow-y-auto overscroll-contain"
        >
          {items.map((item, i) => (
            <MenuItem
              key={String(item.value)}
              id={optionId(i)}
              role="option"
              aria-selected={i === selectedIndex}
              tabIndex={-1}
              selected={i === selectedIndex}
              active={i === active}
              label={item.label}
              onMouseDown={(event) => event.preventDefault()}
              onMouseMove={() => active !== i && setActive(i)}
              onClick={() => choose(i)}
            />
          ))}
        </div>
      </FloatingPanel>
    </>
  );
});
