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

const VARIANTS = {
  ghost: 'border-transparent text-muted hover:bg-hover hover:text-ink aria-expanded:bg-hover aria-expanded:text-ink',
  outline: 'border-line text-muted hover:border-line-strong hover:text-ink',
  primary: 'border-accent bg-accent text-accent-ink hover:opacity-90',
  danger: 'border-transparent text-muted hover:bg-hover hover:text-danger'
};

const PRESSED = 'border-accent bg-accent text-accent-ink';

export const IconButton = forwardRef(function IconButton(
  { label, title, size = 'md', variant = 'ghost', pressed, className, children, type = 'button', ...props },
  ref
) {
  return (
    <button
      ref={ref}
      type={type}
      aria-label={label}
      title={title ?? label}
      aria-pressed={pressed === undefined ? undefined : Boolean(pressed)}
      className={cn(
        'inline-flex shrink-0 items-center justify-center rounded-bench border transition-colors disabled:pointer-events-none disabled:opacity-40 [&>svg]:shrink-0',
        SIZES[size] || SIZES.md,
        pressed ? PRESSED : VARIANTS[variant] || VARIANTS.ghost,
        className
      )}
      {...props}
    >
      {children}
    </button>
  );
});
