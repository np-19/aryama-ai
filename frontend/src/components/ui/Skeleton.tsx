import { cn } from '../../lib/cn';

export const Skeleton = ({ className }: { className?: string }) => (
  <span
    aria-hidden="true"
    className={cn('block animate-pulse rounded-bench bg-hover', className)}
  />
);
