import { createPortal } from 'react-dom';
import { AnimatePresence, motion as Motion } from 'framer-motion';
import { cn } from '../../lib/cn';
import { MOTION_TRANSITION, fadeScale, useMotionSafe } from '../../lib/motion';
import { useAnchoredPosition } from '../../hooks/useFloating';

// A panel anchored to a trigger but rendered in a portal, so overflow-hidden or
// scrolling ancestors (block frames, modal bodies, settings panes) never clip it.
// Opens below the trigger, flips above when there is more room there, and lines
// up with the trigger's right edge when it would run off the screen. Pair it with
// useFloatingDismiss (hooks/useFloating) for outside clicks and Escape.
//   width: the panel's expected width, used for that edge check (default: trigger width)

export const FloatingPanel = ({ open, anchorRef, panelRef, width, height, className, style, children, ...props }) => {
  const reducedMotion = useMotionSafe();
  const pos = useAnchoredPosition(anchorRef, open, { width, height });
  if (typeof document === 'undefined') return null;
  return createPortal(
    <AnimatePresence>
      {open && pos && (
        <Motion.div
          ref={panelRef}
          variants={fadeScale(reducedMotion, { y: pos.bottom === undefined ? 4 : -4, scale: 0.99 })}
          initial="initial"
          animate="animate"
          exit="exit"
          transition={MOTION_TRANSITION}
          className={cn('fixed z-[90] flex flex-col border border-line bg-canvas', className)}
          style={{ ...pos, ...style }}
          {...props}
        >
          {children}
        </Motion.div>
      )}
    </AnimatePresence>,
    document.body
  );
};
