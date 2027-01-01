import type { ReactNode } from 'react';
import { cn } from '../../lib/cn';

export type KbdTone = 'default' | 'accent';

export interface KbdProps {
  children: ReactNode;
  className?: string;
  tone?: KbdTone;
}

export const Kbd = ({ children, className, tone = 'default' }: KbdProps) => (
  <kbd data-tone={tone} className={cn('ui-keycap', className)}>
    {children}
  </kbd>
);
