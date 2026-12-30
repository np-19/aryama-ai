import type { CSSProperties, ReactNode, Ref, RefObject } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, type HTMLMotionProps, type Variants } from 'framer-motion';
import { cn } from '../../lib/cn';
import { popoverMotion, usePrefersReducedMotion } from '../../lib/motion';
import { MotionSurface } from './MotionSurface';
import { useAnchoredPosition } from '../../hooks/useFloating';

// A panel anchored to a trigger but rendered in a portal, so overflow-hidden or
// scrolling ancestors (block frames, modal bodies, settings panes) never clip it.
// Opens below the trigger, flips above when there is more room there, and lines
// up with the trigger's right edge when it would run off the screen. Pair it with
// useFloatingDismiss (hooks/useFloating) for outside clicks and Escape.
//   width: the panel's expected width, used for that edge check (default: trigger width)

export interface FloatingPanelProps extends Omit<HTMLMotionProps<'div'>, 'children' | 'style'> {
  open: boolean;
  anchorRef: RefObject<HTMLElement | null>;
  panelRef?: Ref<HTMLDivElement>;
  width?: number;
  height?: number;
  className?: string;
  style?: CSSProperties;
  children: ReactNode;
}

export const FloatingPanel = ({
  open,
  anchorRef,
  panelRef,
  width,
  height,
  className,
  style,
  children,
  ...props
}: FloatingPanelProps) => {
  const reducedMotion = usePrefersReducedMotion();
  const pos = useAnchoredPosition(anchorRef, open, { width, height });
  if (typeof document === 'undefined') return null;
  return createPortal(
    <AnimatePresence>
      {open && pos && (
        <MotionSurface
          ref={panelRef}
          variants={popoverMotion(reducedMotion, pos.bottom === undefined ? -4 : 4) as unknown as Variants}
          initial="initial"
          animate="animate"
          exit="exit"
          className={cn('fixed z-[90] flex flex-col rounded-surface border border-line bg-panel shadow-surface', className)}
          style={{ ...pos, ...style }}
          {...props}
        >
          {children}
        </MotionSurface>
      )}
    </AnimatePresence>,
    document.body
  );
};
