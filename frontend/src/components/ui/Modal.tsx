import { type ReactNode, type RefObject, useEffect, useLayoutEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, type Variants, motion as Motion } from 'framer-motion';
import { cn } from '../../lib/cn';
import { dialogMotion, drawerMotion, scrimMotion, usePrefersReducedMotion } from '../../lib/motion';
import { MotionSurface } from './MotionSurface';

const FOCUSABLE =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

export type ModalAlign = 'center' | 'top' | 'left' | 'right' | 'fullscreen';

export interface ModalProps {
  open: boolean;
  onClose: () => void;
  onEscape?: () => void;
  children: ReactNode;
  ariaLabel?: string;
  className?: string;
  scrimClassName?: string;
  align?: ModalAlign;
  initialFocusRef?: RefObject<HTMLElement | null>;
}

export const Modal = ({
  open,
  onClose,
  onEscape = onClose,
  children,
  ariaLabel,
  className,
  scrimClassName = 'bg-scrim',
  align = 'center',
  initialFocusRef
}: ModalProps) => {
  const panelRef = useRef<HTMLDivElement>(null);
  const reducedMotion = usePrefersReducedMotion();
  const escapeRef = useRef(onEscape);

  useLayoutEffect(() => {
    escapeRef.current = onEscape;
  }, [onEscape]);

  useEffect(() => {
    if (!open) return undefined;

    const previousFocus = document.activeElement as HTMLElement | null;
    const panel = panelRef.current;
    const focusTarget = (initialFocusRef?.current || panel?.querySelector<HTMLElement>(FOCUSABLE) || panel) as HTMLElement | null;

    const focusTimer = window.setTimeout(() => {
      if (initialFocusRef?.current || !panel?.contains(document.activeElement)) {
        focusTarget?.focus({ preventScroll: true });
      }
    }, 0);

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        escapeRef.current();
        return;
      }

      if (event.key !== 'Tab' || !panel) return;

      const nodes = Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
        (element) => element.offsetParent !== null && element.tabIndex >= 0
      );

      if (nodes.length === 0) {
        event.preventDefault();
        panel.focus();
        return;
      }

      const first = nodes[0];
      const last = nodes[nodes.length - 1];

      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', handleKeyDown, true);
    return () => {
      window.clearTimeout(focusTimer);
      document.removeEventListener('keydown', handleKeyDown, true);
      if (document.activeElement === document.body || panel?.contains(document.activeElement)) {
        previousFocus?.focus?.({ preventScroll: true });
      }
    };
  }, [open, initialFocusRef]);

  const fullscreen = align === 'fullscreen';
  const panelVariants = align === 'left'
    ? drawerMotion(reducedMotion, '-100%')
    : align === 'right'
      ? drawerMotion(reducedMotion, '100%')
      : dialogMotion(reducedMotion, fullscreen);

  return createPortal(
    <AnimatePresence>
      {open && (
        <MotionSurface
          key="modal"
          modal
          className={cn(
            'fixed inset-0 z-[80] flex',
            fullscreen ? 'overflow-hidden' : 'overflow-y-auto',
            align === 'left' && 'items-stretch justify-start',
            align === 'right' && 'items-stretch justify-end',
            align === 'top' && 'items-start justify-center p-4 pt-[12vh]',
            align === 'center' && 'items-center justify-center p-4'
          )}
          initial="initial"
          animate="animate"
          exit="exit"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) onClose();
          }}
        >
          <Motion.div
            aria-hidden="true"
            className={cn('pointer-events-none fixed inset-0', scrimClassName)}
            variants={scrimMotion(reducedMotion) as unknown as Variants}
          />
          <Motion.div
            ref={panelRef}
            role="dialog"
            aria-modal="true"
            aria-label={ariaLabel}
            tabIndex={-1}
            variants={panelVariants as unknown as Variants}
            className={cn(
              'w-full border border-line bg-panel outline-none',
              fullscreen ? 'absolute inset-0' : 'relative my-auto',
              (align === 'center' || align === 'top') && 'rounded-surface shadow-surface',
              className
            )}
          >
            {children}
          </Motion.div>
        </MotionSurface>
      )}
    </AnimatePresence>,
    document.body
  );
};
