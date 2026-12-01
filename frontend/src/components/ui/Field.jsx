import { forwardRef } from 'react';
import { cn } from '../../lib/cn';

// Shared text fields: one background, one border, and the accent on focus.
const FIELD =
  'w-full rounded-bench border border-line bg-raised text-ink outline-none transition-colors placeholder:text-note hover:border-line-strong focus:border-accent disabled:opacity-50';

export const Input = forwardRef(function Input({ className, type = 'text', ...props }, ref) {
  return (
    <input
      ref={ref}
      type={type}
      className={cn(FIELD, 'h-8 px-2.5 text-small', className)}
      {...props}
    />
  );
});

export const Textarea = forwardRef(function Textarea({ className, ...props }, ref) {
  return (
    <textarea
      ref={ref}
      className={cn(FIELD, 'resize-none px-2.5 py-2 text-small leading-5', className)}
      {...props}
    />
  );
});

export const Select = forwardRef(function Select({ className, children, ...props }, ref) {
  return (
    <select ref={ref} className={cn(FIELD, 'h-8 px-2 text-small', className)} {...props}>
      {children}
    </select>
  );
});

export const FieldLabel = ({ className, children, ...props }) => (
  <label className={cn('label mb-1.5 block', className)} {...props}>
    {children}
  </label>
);
