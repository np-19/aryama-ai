import { AnimatePresence, motion as Motion } from 'framer-motion';
import { Check } from 'lucide-react';
import { cn } from '../../lib/cn';
import { MOTION_TRANSITION, fadeScale, useMotionSafe } from '../../lib/motion';
import { ListRow } from './ListRow';

// The one dropdown surface. Put it inside a `relative` wrapper next to its trigger.
//   placement "down": below the trigger (full-width under the top bar on phones)
//   placement "up":   above the trigger (the composer)
//   placement "start": below the trigger, aligned to its left edge
// Width is a layout class from the caller (e.g. w-72).

const PLACEMENT = {
  down: 'fixed inset-x-2.5 top-10 sm:absolute sm:inset-x-auto sm:right-0 sm:top-full sm:mt-1.5',
  up: 'absolute bottom-full right-0 mb-1.5 max-w-[calc(100vw-1.25rem)]',
  // below the trigger, left edges lined up (a button inside the text column)
  start: 'absolute left-0 top-full mt-1.5 max-w-[calc(100vw-1.25rem)]'
};

export const MenuPopover = ({ open, placement = 'down', className, children, ...props }) => {
  const reducedMotion = useMotionSafe();
  return (
    <AnimatePresence>
      {open && (
        <Motion.div
          variants={fadeScale(reducedMotion, { y: 4, scale: 0.99 })}
          initial="initial"
          animate="animate"
          exit="exit"
          transition={MOTION_TRANSITION}
          className={cn('z-50 border border-line bg-canvas p-1', PLACEMENT[placement], className)}
          {...props}
        >
          {children}
        </Motion.div>
      )}
    </AnimatePresence>
  );
};

export const MenuLabel = ({ children }) => (
  <p
    aria-hidden="true"
    className="px-2 pb-0.5 pt-2 font-mono text-caption uppercase tracking-widest text-note first:pt-1"
  >
    {children}
  </p>
);

// One choice. Selected shows the accent rule and a check; `detail` adds a second line.
export const MenuItem = ({ selected = false, active = false, label, detail, aside, as, ...props }) => (
  <ListRow
    as={as}
    selected={selected}
    active={active}
    density="default"
    className={cn('cursor-pointer', active && 'outline outline-1 -outline-offset-1 outline-line-strong')}
    {...props}
  >
    <span className="min-w-0 flex-1">
      <span className="block truncate text-small font-medium text-ink">{label}</span>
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
