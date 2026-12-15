import { forwardRef } from 'react';
import { cn } from '../../lib/cn';

// The one icon-only button. The icon is sized here (a child's own size class is
// overridden), so every icon button of a size looks the same.
//   sm  rows and block headers: 28px on touch screens, 24px with a mouse
//   md  bars, modal headers, list actions: 28px
//   lg  the composer: 32px
// `pressed` makes it a toggle (aria-pressed, accent fill when on).

const SIZES = {
  sm: 'size-7 md:size-6 [&>svg]:size-3',
  md: 'size-7 [&>svg]:size-3.5',
  lg: 'size-8 [&>svg]:size-4'
};

export const IconButton = forwardRef(function IconButton(
  { label, title, size = 'md', variant = 'ghost', pressed, className, children, type = 'button', ...props },
  ref
) {
  return (
    <button
      ref={ref}
      type={type}
      aria-label={label}
      data-variant={pressed ? 'primary' : variant}
      title={title ?? label}
      aria-pressed={pressed === undefined ? undefined : Boolean(pressed)}
      className={cn(
        'ui-action ui-icon-button inline-flex shrink-0 items-center justify-center [&>svg]:shrink-0',
        SIZES[size] || SIZES.md,
        className
      )}
      {...props}
    >
      {children}
    </button>
  );
});
