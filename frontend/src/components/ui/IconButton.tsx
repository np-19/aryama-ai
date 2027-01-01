import { type ButtonHTMLAttributes, forwardRef } from 'react';
import { cn } from '../../lib/cn';

// The one icon-only button. The icon is sized here (a child's own size class is
// overridden), so every icon button of a size looks the same.
// Compact chrome on desktop, with a larger hit area on phones.

export type IconButtonSize = 'xs' | 'sm' | 'md' | 'lg';
export type IconButtonVariant = 'primary' | 'secondary' | 'outline' | 'ghost' | 'danger';

const SIZES: Partial<Record<IconButtonSize, string>> = {
  xs: 'size-6 [&>svg]:size-3',
  sm: 'size-7 [&>svg]:size-3.5',
  md: 'size-8 [&>svg]:size-4',
  lg: 'size-9 [&>svg]:size-[1.125rem]'
};

export interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  label: string;
  title?: string;
  size?: IconButtonSize;
  variant?: IconButtonVariant;
  pressed?: boolean;
}

export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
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
        'ui-action ui-icon-button inline-grid shrink-0 place-items-center',
        SIZES[size] || SIZES.md,
        className
      )}
      {...props}
    >
      {children}
    </button>
  );
});
