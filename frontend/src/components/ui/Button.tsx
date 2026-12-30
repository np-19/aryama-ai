import { type ButtonHTMLAttributes, forwardRef } from 'react';
import { cn } from '../../lib/cn';

// Text actions share interaction styles with IconButton. Size and type live here;
// callers pass layout classes only (margins, width, position, visibility).
//
// mono: the app's mono uppercase text action (COPY, OPEN, SHOW). Pair it with size "mini"
// inside blocks and messages, "xs" in bars.

export type ButtonVariant = 'primary' | 'secondary' | 'outline' | 'ghost' | 'danger' | 'quiet' | 'code';
export type ButtonSize = 'mini' | 'xs' | 'sm' | 'md' | 'lg' | 'inline';

const sizes: Record<ButtonSize, string> = {
  mini: 'h-6 gap-1 px-1.5',
  xs: 'h-7 gap-1.5 px-2.5',
  sm: 'h-8 gap-1.5 px-2.5',
  md: 'h-9 gap-2 px-3',
  lg: 'h-10 gap-2 px-4',
  // Sits in running text: no box of its own.
  inline: 'h-auto gap-1 p-0'
};

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  mono?: boolean;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { className, variant = 'secondary', size = 'md', mono = false, type = 'button', children, ...props },
  ref
) {
  return (
    <button
      ref={ref}
      type={type}
      data-variant={variant}
      className={cn(
        'ui-action ui-button inline-flex select-none items-center justify-center [&>svg]:shrink-0',
        mono
          ? 'font-mono text-caption uppercase tracking-[0.08em] [&>svg]:size-3'
          : 'text-small font-medium [&>svg]:size-3.5',
        sizes[size] || sizes.md,
        className
      )}
      {...props}
    >
      {children}
    </button>
  );
});
