import { forwardRef } from 'react';
import { cn } from '../../lib/cn';

// The one text button. `cn` only joins classes (no conflict merging), so colour, size and
// type live here; callers pass layout classes only (margins, width, position, visibility).
//
// mono: the app's mono uppercase text action (COPY, OPEN, SHOW). Pair it with size "mini"
// inside blocks and messages, "xs" in bars.

const variants = {
  primary: 'border-accent bg-accent text-accent-ink hover:opacity-90 active:opacity-80',
  secondary: 'border-line-strong bg-transparent text-ink hover:bg-hover active:bg-active',
  outline: 'border-line bg-transparent text-ink hover:border-line-strong hover:bg-hover',
  ghost:
    'border-transparent bg-transparent text-muted hover:bg-hover hover:text-ink aria-expanded:bg-hover aria-expanded:text-ink aria-pressed:bg-active aria-pressed:text-ink',
  quiet: 'border-transparent bg-transparent text-ink hover:bg-hover',
  danger:
    'border-danger/50 bg-transparent text-danger hover:border-danger hover:bg-danger/10 active:bg-danger/15',
  // For the dark code surfaces (code blocks), where hover fills would vanish.
  code: 'border-transparent bg-transparent text-code-muted hover:text-code-ink',
  link: 'border-transparent bg-transparent text-ink underline decoration-line-strong underline-offset-2 hover:decoration-ink'
};

const sizes = {
  mini: 'h-6 gap-1 px-1.5',
  xs: 'h-7 gap-1.5 px-2.5',
  sm: 'h-8 gap-1.5 px-2.5',
  md: 'h-9 gap-2 px-3',
  lg: 'h-10 gap-2 px-4',
  // Sits in running text: no box of its own.
  inline: 'h-auto gap-1 p-0'
};

export const Button = forwardRef(function Button(
  { className, variant = 'secondary', size = 'md', mono = false, type = 'button', children, ...props },
  ref
) {
  return (
    <button
      ref={ref}
      type={type}
      className={cn(
        'inline-flex select-none items-center justify-center rounded-bench border transition-colors duration-150 disabled:pointer-events-none disabled:opacity-40 [&>svg]:shrink-0',
        mono
          ? 'font-mono text-caption uppercase tracking-[0.08em] [&>svg]:size-3'
          : 'text-small font-medium [&>svg]:size-3.5',
        variants[variant] || variants.secondary,
        sizes[size] || sizes.md,
        className
      )}
      {...props}
    >
      {children}
    </button>
  );
});
