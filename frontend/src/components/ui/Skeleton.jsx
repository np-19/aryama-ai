import { cn } from '../../lib/cn';

export const Skeleton = ({ className }) => (
  <span
    aria-hidden="true"
    className={cn('block animate-pulse rounded-bench bg-hover', className)}
  />
);
