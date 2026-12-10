import { createElement, forwardRef } from 'react';
import { cn } from '../../lib/cn';

// The one clickable list row: sidebar chats, menu items, inspector rows, palette results.
// selected: 2px accent left rule + accent tint. active: keyboard highlight (listboxes).
// density: compact 28px · default 32px · roomy (two-line cards).
// as="div" for a row that holds its own buttons (pair with PlainButton inside).

const DENSITY = {
  compact: 'min-h-7 gap-2 px-2 py-1',
  default: 'min-h-8 gap-2 px-2.5 py-1.5',
  roomy: 'gap-3 px-2 py-3 sm:gap-4'
};

export const ListRow = forwardRef(function ListRow(
  { as = 'button', selected = false, active = false, density = 'default', className, children, ...props },
  ref
) {
  return createElement(
    as,
    {
      ref,
      ...(as === 'button' ? { type: 'button' } : null),
      className: cn(
        'group flex w-full min-w-0 items-center border-l-2 text-left transition-colors',
        DENSITY[density] || DENSITY.default,
        selected
          ? 'border-accent bg-accent-tint text-ink'
          : cn('border-transparent text-muted hover:bg-hover hover:text-ink', active && 'bg-hover text-ink'),
        className
      ),
      ...props
    },
    children
  );
});

// A button with no look of its own, for content that is itself the target: a row's
// title inside a ListRow as="div", an image thumbnail. Keeps the focus ring and type.
export const PlainButton = forwardRef(function PlainButton(
  { className, type = 'button', children, ...props },
  ref
) {
  return (
    <button ref={ref} type={type} className={cn('min-w-0 text-left', className)} {...props}>
      {children}
    </button>
  );
});
