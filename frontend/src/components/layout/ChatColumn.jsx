import { createElement } from 'react';
import { cn } from '../../lib/cn';

/**
 * Single source of truth for the chat column width and gutters.
 */
export const ChatColumn = ({ as: Tag = 'div', className, children, ...props }) =>
  createElement(
    Tag,
    {
      className: cn('mx-auto w-[92%] max-w-[840px] sm:w-[88%]', className),
      ...props
    },
    children
  );
