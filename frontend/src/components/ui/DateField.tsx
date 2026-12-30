import { type ButtonHTMLAttributes, type KeyboardEvent, forwardRef, useCallback, useId, useRef, useState } from 'react';
import { CalendarDays, ChevronLeft, ChevronRight } from 'lucide-react';
import { cn } from '../../lib/cn';
import { useFloatingDismiss } from '../../hooks/useFloating';
import { FloatingPanel } from './Floating';
import { FIELD_LOOK } from './Select';
import { Button } from './Button';
import { IconButton } from './IconButton';

// A date field with our own month calendar in place of the OS picker. The value is the
// same "YYYY-MM-DD" string an <input type="date"> gives ('' when empty), in local time.
// Focus stays on the trigger while the calendar is open; arrows move a day or a week,
// PageUp/PageDown a month, Home/End the week's ends, Enter picks, Escape closes.

const STATE = '';
const INVALID = '';
const SIZES = { sm: 'h-7 px-2.5 text-small', md: 'h-9 px-3 text-small', lg: 'h-10 px-3 text-body' } as const;
const WEEKDAYS = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'] as const;

export type DateFieldSize = keyof typeof SIZES;
export type DateFieldVariant = 'field' | 'bare';

export interface DateFieldProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'value' | 'onChange'> {
  value?: string | null;
  onChange?: (value: string) => void;
  placeholder?: string;
  size?: DateFieldSize;
  variant?: DateFieldVariant;
  invalid?: boolean;
  disabled?: boolean;
}

const pad = (n: number): string => String(n).padStart(2, '0');
const toIso = (d: Date): string => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parseIso = (s?: string | null): Date | null => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || ''));
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return Number.isNaN(d.getTime()) ? null : d;
};
const addDays = (d: Date, n: number): Date => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const addMonths = (d: Date, n: number): Date => {
  const target = new Date(d.getFullYear(), d.getMonth() + n, 1);
  const last = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate();
  return new Date(target.getFullYear(), target.getMonth(), Math.min(d.getDate(), last));
};
const sameDay = (a: Date | null, b: Date | null): boolean => Boolean(a && b && toIso(a) === toIso(b));
const mondayIndex = (d: Date): number => (d.getDay() + 6) % 7;

const formatDate = (d: Date): string =>
  d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });

export const DateField = forwardRef<HTMLButtonElement, DateFieldProps>(function DateField(
  { value, onChange, placeholder = 'Pick a date', size = 'md', variant = 'field', invalid = false, disabled = false, className, ...props },
  ref
) {
  const selected = parseIso(value);
  const [open, setOpen] = useState(false);
  const [cursor, setCursor] = useState<Date>(() => selected || new Date());
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const gridId = useId();
  const cellId = (d: Date) => `${gridId}-${toIso(d)}`;

  const setRefs = (node: HTMLButtonElement | null) => {
    triggerRef.current = node;
    if (typeof ref === 'function') ref(node);
    else if (ref) ref.current = node;
  };

  const close = useCallback(() => setOpen(false), []);
  useFloatingDismiss([triggerRef, panelRef], open, close);

  const show = () => {
    if (disabled) return;
    setCursor(selected || new Date());
    setOpen(true);
  };

  const pick = (d: Date | null) => {
    setOpen(false);
    onChange?.(d ? toIso(d) : '');
    triggerRef.current?.focus();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    const { key } = event;
    if (!open) {
      if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(key)) {
        event.preventDefault();
        show();
      } else if ((key === 'Backspace' || key === 'Delete') && value) {
        event.preventDefault();
        onChange?.('');
      }
      return;
    }
    const moves: Record<string, () => Date> = {
      ArrowLeft: () => addDays(cursor, -1),
      ArrowRight: () => addDays(cursor, 1),
      ArrowUp: () => addDays(cursor, -7),
      ArrowDown: () => addDays(cursor, 7),
      PageUp: () => addMonths(cursor, event.shiftKey ? -12 : -1),
      PageDown: () => addMonths(cursor, event.shiftKey ? 12 : 1),
      Home: () => addDays(cursor, -mondayIndex(cursor)),
      End: () => addDays(cursor, 6 - mondayIndex(cursor))
    };
    const move = moves[key];
    if (move) {
      event.preventDefault();
      setCursor(move());
    } else if (key === 'Enter' || key === ' ') {
      event.preventDefault();
      pick(cursor);
    } else if (key === 'Tab') {
      setOpen(false);
    }
  };

  // Six rows starting on the Monday on or before the 1st; days outside the month are blank.
  const first = new Date(cursor.getFullYear(), cursor.getMonth(), 1);
  const start = addDays(first, -mondayIndex(first));
  const weeks = Array.from({ length: 6 }, (_, w) => Array.from({ length: 7 }, (_, d) => addDays(start, w * 7 + d)));
  const visibleWeeks = weeks.filter((week) => week.some((d) => d.getMonth() === cursor.getMonth()));
  const today = new Date();
  const monthLabel = cursor.toLocaleDateString(undefined, { month: 'long', year: 'numeric' });

  return (
    <>
      <button
        ref={setRefs}
        type="button"
        aria-haspopup="grid"
        aria-expanded={open}
        aria-controls={open ? gridId : undefined}
        aria-activedescendant={open ? cellId(cursor) : undefined}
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
        <span className={cn('min-w-0 flex-1 truncate tabular-nums', !selected && 'text-note')}>
          {selected ? formatDate(selected) : placeholder}
        </span>
        <CalendarDays aria-hidden="true" className="size-3.5 shrink-0 text-muted" />
      </button>
      <FloatingPanel open={open} anchorRef={triggerRef} panelRef={panelRef} width={248} height={300} className="w-[248px] p-2">
        <div className="mb-1.5 flex items-center justify-between">
          <IconButton size="sm" label="Previous month" onMouseDown={(e) => e.preventDefault()} onClick={() => setCursor(addMonths(cursor, -1))}>
            <ChevronLeft />
          </IconButton>
          <span aria-live="polite" className="font-mono text-caption tracking-[0.08em] text-ink uppercase">
            {monthLabel}
          </span>
          <IconButton size="sm" label="Next month" onMouseDown={(e) => e.preventDefault()} onClick={() => setCursor(addMonths(cursor, 1))}>
            <ChevronRight />
          </IconButton>
        </div>
        <div id={gridId} role="grid" aria-label={monthLabel} className="grid grid-cols-7 gap-px">
          {WEEKDAYS.map((d) => (
            <span key={d} role="columnheader" className="flex h-6 items-center justify-center font-mono text-tiny text-note uppercase">
              {d}
            </span>
          ))}
          {visibleWeeks.flat().map((d) => {
            if (d.getMonth() !== cursor.getMonth()) return <span key={toIso(d)} aria-hidden="true" />;
            const isSelected = sameDay(d, selected);
            const isCursor = sameDay(d, cursor);
            const isToday = sameDay(d, today);
            return (
              <button
                key={toIso(d)}
                id={cellId(d)}
                type="button"
                role="gridcell"
                tabIndex={-1}
                aria-selected={isSelected}
                aria-current={isToday ? 'date' : undefined}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => pick(d)}
                className={cn(
                  'flex h-8 items-center justify-center rounded-bench border text-small tabular-nums transition-colors',
                  isSelected
                    ? 'border-accent bg-accent text-accent-ink'
                    : cn('text-ink hover:bg-hover', isCursor ? 'border-line-strong bg-hover' : 'border-transparent'),
                  isToday && !isSelected && 'font-semibold underline decoration-accent underline-offset-4'
                )}
              >
                {d.getDate()}
              </button>
            );
          })}
        </div>
        <div className="mt-1.5 flex items-center justify-between border-t border-line pt-1.5">
          <Button variant="ghost" size="mini" mono onMouseDown={(e) => e.preventDefault()} onClick={() => pick(new Date())}>
            Today
          </Button>
          {value ? (
            <Button variant="ghost" size="mini" mono onMouseDown={(e) => e.preventDefault()} onClick={() => pick(null)}>
              Clear
            </Button>
          ) : null}
        </div>
      </FloatingPanel>
    </>
  );
});
