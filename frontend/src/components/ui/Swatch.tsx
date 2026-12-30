import type { ButtonHTMLAttributes } from 'react';
import { cn } from '../../lib/cn';

// A colour choice: a 28px square showing the colour, ink border when picked.
// Extra data-* props (e.g. data-accent) set the colour the inner square shows.
export interface SwatchProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  label: string;
  pressed?: boolean;
}

export const Swatch = ({ label, pressed, className, ...props }: SwatchProps) => (
  <button
    type="button"
    aria-label={label}
    title={label}
    aria-pressed={Boolean(pressed)}
    className={cn(
      'flex size-7 items-center justify-center overflow-hidden rounded-bench p-0 transition-colors disabled:cursor-not-allowed disabled:opacity-40',
      pressed ? 'border-2 border-ink' : 'border border-line hover:border-line-strong',
      className
    )}
    {...props}
  >
    <span className="block size-full bg-accent" />
  </button>
);
