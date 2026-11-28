import { cn } from '../../lib/cn';

export const Kbd = ({ children, className }) => (
  <kbd
    className={cn(
      'inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-bench border border-line bg-panel px-1 font-mono text-caption leading-none text-muted',
      className
    )}
  >
    {children}
  </kbd>
);
