import {
  type InputHTMLAttributes,
  type LabelHTMLAttributes,
  type ReactNode,
  type TextareaHTMLAttributes,
  forwardRef
} from 'react';
import { Search } from 'lucide-react';
import { cn } from '../../lib/cn';

// Shared text fields use a recessed rounded surface matching SearchField and AuthField.
const FIELD = 'ui-field-text ui-input-field w-full disabled:opacity-50';
const STATE = '';
const INVALID = '';

// sm: inline edits inside list rows · md: default · lg: standalone forms (auth)
const INPUT_SIZES = {
  sm: 'h-7 px-2.5 text-small',
  md: 'h-9 px-3 text-small',
  lg: 'h-10 px-3 text-body'
} as const;

export type InputSize = keyof typeof INPUT_SIZES;

export interface InputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'size'> {
  size?: InputSize;
  invalid?: boolean;
}

export const Input = forwardRef<HTMLInputElement, InputProps>(function Input(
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

export interface SearchFieldProps extends InputHTMLAttributes<HTMLInputElement> {
  inputClassName?: string;
  trailing?: ReactNode;
}

// Text field with a leading search icon and an optional trailing slot (e.g. a Clear action).
export const SearchField = forwardRef<HTMLInputElement, SearchFieldProps>(function SearchField(
  { className, inputClassName, trailing, ...props },
  ref
) {
  return (
    <div
      className={cn(
        'ui-search-field flex min-h-9 w-full items-center gap-2',
        className
      )}
    >
      <Search className="size-3.5 shrink-0 text-muted" aria-hidden />
      <input
        ref={ref}
        type="text"
        className={cn(
          'ui-field-text min-w-0 flex-1 bg-transparent',
          inputClassName || 'text-small'
        )}
        {...props}
      />
      {trailing}
    </div>
  );
});

export interface TextareaProps extends TextareaHTMLAttributes<HTMLTextAreaElement> {
  variant?: 'field' | 'bare';
}

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaProps>(function Textarea(
  { className, variant = 'field', ...props },
  ref
) {
  return (
    <textarea
      ref={ref}
      data-variant={variant}
      className={cn(
        'resize-none',
        variant === 'bare' ? 'ui-field-text bg-transparent' : cn(FIELD, STATE, 'px-3 py-2 text-small leading-5'),
        className
      )}
      {...props}
    />
  );
});

export interface CheckboxProps extends InputHTMLAttributes<HTMLInputElement> {
  children?: ReactNode;
}

export const Checkbox = forwardRef<HTMLInputElement, CheckboxProps>(function Checkbox(
  { children, className, ...props },
  ref
) {
  return (
    <label className={cn('inline-flex items-center gap-1.5', className)}>
      <input ref={ref} type="checkbox" className="ui-checkbox" {...props} />
      {children}
    </label>
  );
});

// Dropdown and date fields draw their own popovers (no OS list or calendar).
export { Select } from './Select';
export { DateField } from './DateField';

export const FieldLabel = ({ className, children, ...props }: LabelHTMLAttributes<HTMLLabelElement>) => (
  <label className={cn('label mb-1.5 block', className)} {...props}>
    {children}
  </label>
);
