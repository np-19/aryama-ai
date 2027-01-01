import { type ButtonHTMLAttributes, forwardRef } from 'react';
import { cn } from '../../lib/cn';

// Text actions share interaction styles with IconButton. Size and type live here;
// callers pass layout classes only (margins, width, position, visibility).
//
// Keep compact action labels distinct from full-size form actions.

export type ButtonVariant = 'primary' | 'secondary' | 'outline' | 'ghost' | 'danger' | 'quiet' | 'code';
export type ButtonSize = 'mini' | 'xs' | 'sm' | 'md' | 'lg' | 'inline';

const sizes: Record<ButtonSize, string> = {
  mini: 'h-6 gap-1.5 px-2',
  xs: 'h-7 gap-1.5 px-2.5',
  sm: 'h-8 gap-2 px-3',
  md: 'h-9 gap-2 px-3.5',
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
      data-size={size}
      className={cn(
        'ui-action ui-button inline-flex select-none items-center justify-center [&>svg]:shrink-0',
        mono
          ? 'text-caption font-semibold tracking-[0.025em] [&>svg]:size-3'
          : 'text-small font-semibold [&>svg]:size-3.5',
        sizes[size] || sizes.md,
        className
      )}
      {...props}
    >
      {children}
    </button>
  );
});
