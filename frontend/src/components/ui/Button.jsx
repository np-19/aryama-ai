import { forwardRef } from 'react';
import { cn } from '../../lib/cn';

const variants = {
  primary:
    'border border-inverse bg-inverse text-inverse-ink hover:opacity-90 active:opacity-80',
  secondary:
    'border border-line-strong bg-transparent text-ink hover:bg-hover active:bg-active',
  outline:
    'border border-line bg-transparent text-ink hover:border-line-strong hover:bg-hover',
  ghost:
    'border border-transparent bg-transparent text-muted hover:bg-hover hover:text-ink',
  quiet:
    'border border-transparent bg-transparent text-ink hover:bg-hover',
  danger:
    'border border-dashed border-line-strong bg-transparent text-ink hover:bg-hover'
};

const sizes = {
  sm: 'h-8 gap-1.5 px-2.5 text-small',
  md: 'h-9 gap-2 px-3 text-small',
  lg: 'h-10 gap-2 px-4 text-small',
  icon: 'size-8 justify-center'
};

export const Button = forwardRef(function Button(
  {
    className,
    variant = 'secondary',
    size = 'md',
    type = 'button',
    children,
    ...props
  },
  ref
) {
  return (
    <button
      ref={ref}
      type={type}
      className={cn(
        'inline-flex select-none items-center justify-center rounded-bench font-medium transition-colors duration-150 disabled:opacity-40',
        variants[variant],
        sizes[size],
        className
      )}
      {...props}
    >
      {children}
    </button>
  );
});
