import type { TargetAndTransition, Variants } from 'framer-motion';
import { useMediaQuery } from '../hooks/useIsMobile';

const ENTER_EASE: [number, number, number, number] = [0.22, 1, 0.36, 1];
const EXIT_EASE: [number, number, number, number] = [0.4, 0, 0.6, 1];

export const usePrefersReducedMotion = (): boolean =>
  useMediaQuery('(prefers-reduced-motion: reduce)');

export interface SurfaceMotion extends Variants {
  initial: TargetAndTransition;
  animate: TargetAndTransition & {
    transition: { duration: number; ease: [number, number, number, number] };
  };
  exit: TargetAndTransition & {
    transition: { duration: number; ease: [number, number, number, number] };
  };
}

const surface = (
  reduced: boolean,
  hidden: TargetAndTransition,
  visible: TargetAndTransition,
  enter: number,
  exit: number
): SurfaceMotion => ({
  initial: hidden,
  animate: {
    ...visible,
    transition: { duration: reduced ? 0.08 : enter, ease: ENTER_EASE }
  },
  exit: {
    ...hidden,
    transition: { duration: reduced ? 0.06 : exit, ease: EXIT_EASE }
  }
});

export const popoverMotion = (reduced: boolean, offset: number): SurfaceMotion =>
  surface(
    reduced,
    { opacity: 0, transform: reduced ? 'none' : `translateY(${offset}px)` },
    { opacity: 1, transform: 'none' },
    0.15,
    0.1
  );

export const dialogMotion = (reduced: boolean, fullscreen = false): SurfaceMotion =>
  surface(
    reduced,
    { opacity: 0, transform: reduced || fullscreen ? 'none' : 'translateY(6px)' },
    { opacity: 1, transform: 'none' },
    0.2,
    0.12
  );

export const drawerMotion = (reduced: boolean, from: string): SurfaceMotion =>
  surface(
    reduced,
    reduced ? { opacity: 0, transform: 'none' } : { transform: `translateX(${from})` },
    { opacity: 1, transform: 'none' },
    0.24,
    0.17
  );

export const disclosureMotion = (reduced: boolean): SurfaceMotion => ({
  initial: { height: 0, opacity: 0 },
  animate: {
    height: 'auto',
    opacity: 1,
    transition: { duration: reduced ? 0 : 0.18, ease: ENTER_EASE }
  },
  exit: {
    height: 0,
    opacity: 0,
    transition: { duration: reduced ? 0 : 0.15, ease: EXIT_EASE }
  }
});

export const scrimMotion = (reduced: boolean): SurfaceMotion =>
  surface(reduced, { opacity: 0 }, { opacity: 1 }, 0.19, 0.15);
