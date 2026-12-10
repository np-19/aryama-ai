import { useReducedMotion } from 'framer-motion';

/** Shared motion budget: subtle and fast. */
export const MOTION_DURATION = 0.16;
export const MOTION_EASE = [0.16, 1, 0.3, 1];
export const MOTION_TRANSITION = { duration: MOTION_DURATION, ease: MOTION_EASE };

/**
 * Under prefers-reduced-motion we keep near-instant opacity fades but drop
 * all movement, scale, and height animation.
 */
export const useMotionSafe = () => Boolean(useReducedMotion());

export const fadeScale = (reduced, { scale = 0.98, y = 0 } = {}) => ({
  initial: { opacity: 0, scale: reduced ? 1 : scale, y: reduced ? 0 : y },
  animate: { opacity: 1, scale: 1, y: 0 },
  exit: { opacity: 0, scale: reduced ? 1 : scale, y: reduced ? 0 : y }
});

export const fade = () => ({
  initial: { opacity: 0 },
  animate: { opacity: 1 },
  exit: { opacity: 0 }
});

export const slideX = (reduced, from) => ({
  initial: { x: reduced ? 0 : from },
  animate: { x: 0 },
  exit: { x: reduced ? 0 : from }
});

export const collapse = (reduced) => ({
  initial: { height: 0, opacity: 0 },
  animate: { height: 'auto', opacity: 1 },
  exit: { height: 0, opacity: 0 },
  transition: reduced
    ? { duration: 0 }
    : { duration: MOTION_DURATION, ease: MOTION_EASE }
});
