import type { ReactNode } from 'react';
import { cn } from '../../lib/cn';

// tone="accent" for a hint sitting on an accent fill (primary button, selected row).
// Colours are chosen per tone rather than overridden through className: `cn` only
// joins classes, so two colour utilities would both apply and the CSS order would win.
const TONES = {
  default: 'border-line bg-panel text-muted',
  accent: 'border-accent-ink/50 bg-transparent text-accent-ink'
} as const;

export type KbdTone = keyof typeof TONES;

export interface KbdProps {
  children: ReactNode;
  className?: string;
  tone?: KbdTone;
}

export const Kbd = ({ children, className, tone = 'default' }: KbdProps) => (
  <kbd
    className={cn(
      'inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-sm border px-1 font-mono text-caption leading-none',
      TONES[tone] || TONES.default,
      className
    )}
  >
    {children}
  </kbd>
);
