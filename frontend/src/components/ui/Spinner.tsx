import { cn } from '../../lib/cn';

export const Spinner = ({ className }: { className?: string }) => (
  <span
    role="status"
    aria-label="Loading"
    className={cn('inline-flex h-3 items-end gap-[2px]', className)}
  >
    <span className="h-2 w-[2px] animate-pulse bg-current" />
    <span className="h-3 w-[2px] animate-pulse bg-current [animation-delay:120ms]" />
    <span className="h-1.5 w-[2px] animate-pulse bg-current [animation-delay:240ms]" />
  </span>
);
