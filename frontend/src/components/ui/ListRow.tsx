import {
  type ButtonHTMLAttributes,
  type ElementType,
  type HTMLAttributes,
  createElement,
  forwardRef
} from 'react';
import { cn } from '../../lib/cn';

// The one clickable list row: sidebar chats, menu items, inspector rows, palette results.
// selected: accent tint. active: keyboard highlight (listboxes).
// density: compact 28px · default 32px · roomy (two-line cards).
// as="div" for a row that holds its own buttons (pair with PlainButton inside).

const DENSITY = {
  compact: 'min-h-8 gap-2 px-3 py-1.5',
  default: 'min-h-9 gap-2 px-3 py-2',
  roomy: 'gap-3 px-3 py-3 sm:gap-4'
} as const;

export type ListRowDensity = keyof typeof DENSITY;

export interface ListRowProps extends HTMLAttributes<HTMLElement> {
  as?: ElementType;
  selected?: boolean;
  active?: boolean;
  density?: ListRowDensity;
  disabled?: boolean;
  type?: 'button' | 'submit' | 'reset';
  to?: string;
}

export const ListRow = forwardRef<HTMLElement, ListRowProps>(function ListRow(
  { as = 'button', selected = false, active = false, density = 'default', className, children, ...props },
  ref
) {
  return createElement(
    as,
    {
      ref,
      ...(as === 'button' ? { type: 'button' } : null),
      'data-selected': selected || undefined,
      'data-highlighted': active || undefined,
      className: cn(
        'ui-row group flex w-full min-w-0 items-center text-left text-muted',
        DENSITY[density] || DENSITY.default,
        className
      ),
      ...props
    },
    children
  );
});

// A button with no look of its own, for content that is itself the target: a row's
// title inside a ListRow as="div", an image thumbnail. Keeps the focus ring and type.
export const PlainButton = forwardRef<HTMLButtonElement, ButtonHTMLAttributes<HTMLButtonElement>>(
  function PlainButton({ className, type = 'button', children, ...props }, ref) {
    return (
      <button ref={ref} type={type} className={cn('min-w-0 text-left', className)} {...props}>
        {children}
      </button>
    );
  }
);
