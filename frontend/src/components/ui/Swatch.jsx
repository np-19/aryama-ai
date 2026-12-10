import { cn } from '../../lib/cn';

// A colour choice: a 28px square showing the colour, ink border when picked.
// Extra data-* props (e.g. data-accent) set the colour the inner square shows.
export const Swatch = ({ label, pressed, className, ...props }) => (
  <button
    type="button"
    aria-label={label}
    title={label}
    aria-pressed={Boolean(pressed)}
    className={cn(
      'flex size-7 items-center justify-center rounded-bench border p-[3px] transition-colors disabled:cursor-not-allowed disabled:opacity-40',
      pressed ? 'border-ink' : 'border-line hover:border-line-strong',
      className
    )}
    {...props}
  >
    <span className="block size-full bg-accent" />
  </button>
);
