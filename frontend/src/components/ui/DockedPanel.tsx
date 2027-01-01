import type { ReactNode } from 'react';
import { AnimatePresence } from 'framer-motion';
import { cn } from '../../lib/cn';
import { usePrefersReducedMotion } from '../../lib/motion';
import { MotionSurface } from './MotionSurface';

export interface DockedPanelProps {
  open: boolean;
  label: string;
  className?: string;
  children: ReactNode;
}

export const DockedPanel = ({ open, label, className, children }: DockedPanelProps) => {
  const reducedMotion = usePrefersReducedMotion();

  return (
    <div className={cn('workspace-dock', className)} data-open={open}>
      <AnimatePresence initial={false}>
        {open && (
          <MotionSurface
            className="workspace-dock-content"
            initial={false}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0.75, transition: { duration: reducedMotion ? 0 : 0.18 } }}
          >
            <aside aria-label={label} className="ui-docked-sheet">{children}</aside>
          </MotionSurface>
        )}
      </AnimatePresence>
    </div>
  );
};
