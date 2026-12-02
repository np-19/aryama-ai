import { forwardRef } from 'react';
import { Search } from 'lucide-react';
import { cn } from '../../lib/cn';

// Shared text fields: one background, one border, and the accent on focus.
const FIELD =
  'w-full rounded-bench border bg-raised text-ink outline-none transition-colors placeholder:text-note disabled:opacity-50';
const STATE = 'border-line hover:border-line-strong focus:border-accent';
const INVALID = 'border-dashed border-ink';

// sm: inline edits inside list rows · md: default · lg: standalone forms (auth)
const INPUT_SIZES = {
  sm: 'h-7 px-2 text-small',
  md: 'h-8 px-2.5 text-small',
  lg: 'h-10 px-3 text-body'
};

export const Input = forwardRef(function Input(
  { className, type = 'text', size = 'md', invalid = false, ...props },
  ref
) {
  return (
    <input
      ref={ref}
      type={type}
      aria-invalid={invalid || undefined}
      className={cn(FIELD, invalid ? INVALID : STATE, INPUT_SIZES[size], className)}
      {...props}
    />
  );
});

// Text field with a leading search icon and an optional trailing slot (e.g. a Clear action).
export const SearchField = forwardRef(function SearchField(
  { className, inputClassName, trailing, ...props },
  ref
) {
  return (
    <div
      className={cn(
        'flex h-8 w-full items-center gap-2 rounded-bench border border-line bg-raised px-2.5 transition-colors focus-within:border-accent hover:border-line-strong',
        className
      )}
    >
      <Search className="size-3.5 shrink-0 text-muted" aria-hidden />
      <input
        ref={ref}
        type="text"
        className={cn(
          'min-w-0 flex-1 bg-transparent text-small text-ink outline-none placeholder:text-note',
          inputClassName
        )}
        {...props}
      />
      {trailing}
    </div>
  );
});

export const Textarea = forwardRef(function Textarea({ className, ...props }, ref) {
  return (
    <textarea
      ref={ref}
      className={cn(FIELD, STATE, 'resize-none px-2.5 py-2 text-small leading-5', className)}
      {...props}
    />
  );
});

export const Select = forwardRef(function Select({ className, children, ...props }, ref) {
  return (
    <select ref={ref} className={cn(FIELD, STATE, 'h-8 px-2 text-small', className)} {...props}>
      {children}
    </select>
  );
});

export const FieldLabel = ({ className, children, ...props }) => (
  <label className={cn('label mb-1.5 block', className)} {...props}>
    {children}
  </label>
);
