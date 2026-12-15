import { createElement } from 'react';
import { cn } from '../../lib/cn';

/**
 * Single source of truth for the chat column width and gutters.
 */
export const ChatColumn = ({ as: Tag = 'div', wide = false, className, children, ...props }) =>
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
