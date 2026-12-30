import type { ElementType, ReactNode } from 'react';
import { AnimatePresence, type HTMLMotionProps, type Variants } from 'framer-motion';
import { Check } from 'lucide-react';
import { cn } from '../../lib/cn';
import { popoverMotion, usePrefersReducedMotion } from '../../lib/motion';
import { MotionSurface } from './MotionSurface';
import { ListRow, type ListRowProps } from './ListRow';

// The one dropdown surface. Put it inside a `relative` wrapper next to its trigger.
//   placement "down": below the trigger (full-width under the top bar on phones)
//   placement "up":   above the trigger (the composer)
//   placement "start": below the trigger, aligned to its left edge
// Width is a layout class from the caller (e.g. w-72).

const PLACEMENT = {
  down: 'fixed inset-x-2.5 top-15 sm:absolute sm:inset-x-auto sm:right-0 sm:top-full sm:mt-1.5',
  up: 'absolute bottom-full right-0 mb-1.5 max-w-[calc(100vw-1.25rem)]',
  // below the trigger, left edges lined up (a button inside the text column)
  start: 'absolute left-0 top-full mt-1.5 max-w-[calc(100vw-1.25rem)]'
} as const;

export type MenuPlacement = keyof typeof PLACEMENT;

export interface MenuPopoverProps extends Omit<HTMLMotionProps<'div'>, 'children'> {
  open: boolean;
  placement?: MenuPlacement;
  children: ReactNode;
}

export const MenuPopover = ({ open, placement = 'down', className, children, ...props }: MenuPopoverProps) => {
  const reducedMotion = usePrefersReducedMotion();
  return (
    <AnimatePresence>
      {open && (
        <MotionSurface
          variants={popoverMotion(reducedMotion, placement === 'up' ? 4 : -4) as unknown as Variants}
          initial="initial"
          animate="animate"
          exit="exit"
          className={cn('z-50 rounded-surface border border-line bg-panel p-1 shadow-surface', PLACEMENT[placement], className)}
          {...props}
        >
          {children}
        </MotionSurface>
      )}
    </AnimatePresence>
  );
};

export const MenuLabel = ({ children }: { children: ReactNode }) => (
  <p
    aria-hidden="true"
    className="px-2 pb-0.5 pt-2 font-mono text-caption uppercase tracking-widest text-note first:pt-1"
  >
    {children}
  </p>
);

export interface MenuItemProps extends Omit<ListRowProps, 'children'> {
  selected?: boolean;
  active?: boolean;
  label: ReactNode;
  detail?: ReactNode;
  aside?: ReactNode;
  as?: ElementType;
}

// One choice. Selected shows a tint and a check; `detail` adds a second line.
export const MenuItem = ({ selected = false, active = false, label, detail, aside, as, ...props }: MenuItemProps) => (
  <ListRow
    as={as}
    selected={selected}
    active={active}
    density="default"
    className="cursor-pointer"
    {...props}
  >
    <span className="min-w-0 flex-1">
      <span className="ui-control-label block truncate text-small font-medium text-ink">{label}</span>
      {detail && <span className="mt-0.5 block text-small leading-4 text-muted">{detail}</span>}
    </span>
    {aside}
    {selected ? (
      <Check className="size-3.5 shrink-0 text-accent" />
    ) : (
      <span className="size-3.5 shrink-0" />
    )}
  </ListRow>
);
