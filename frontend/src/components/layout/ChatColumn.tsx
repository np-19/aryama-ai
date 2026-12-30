import { type ElementType, type HTMLAttributes, type ReactNode, createElement } from 'react';
import { cn } from '../../lib/cn';

export interface ChatColumnProps extends HTMLAttributes<HTMLElement> {
  as?: ElementType;
  wide?: boolean;
  children: ReactNode;
}

/**
 * Single source of truth for the chat column width and gutters.
 */
export const ChatColumn = ({ as: Tag = 'div', wide = false, className, children, ...props }: ChatColumnProps) =>
  createElement(
    Tag,
    {
      className: cn(
        'mx-auto',
        wide ? 'w-[min(100%-2.5rem,920px)]' : 'w-[min(100%-2.5rem,840px)]',
        className
      ),
      ...props
    },
    children
  );
