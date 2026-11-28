import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion as Motion } from 'framer-motion';
import { cn } from '../../lib/cn';
import { MOTION_TRANSITION, fadeScale, useMotionSafe } from '../../lib/motion';

const FOCUSABLE =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

export const Modal = ({
  open,
  onClose,
  children,
  ariaLabel,
  className,
  backdropClassName,
  align = 'center',
  initialFocusRef
}) => {
  const panelRef = useRef(null);
  const reducedMotion = useMotionSafe();

  useEffect(() => {
    if (!open) return undefined;

    const previousFocus = document.activeElement;
    const panel = panelRef.current;
    const focusTarget = initialFocusRef?.current || panel?.querySelector(FOCUSABLE) || panel;

    const focusTimer = window.setTimeout(() => focusTarget?.focus?.(), 0);

    const handleKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onClose();
        return;
      }

      if (event.key !== 'Tab' || !panel) return;

      const nodes = Array.from(panel.querySelectorAll(FOCUSABLE)).filter(
        (element) => element.offsetParent !== null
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
      previousFocus?.focus?.();
    };
  }, [open, onClose, initialFocusRef]);

  const panelVariants = fadeScale(reducedMotion, { scale: 0.99, y: 4 });

  return createPortal(
    <AnimatePresence>
      {open && (
        <Motion.div
          key="modal-backdrop"
          data-modal-open="true"
          className={cn(
            'fixed inset-0 z-[80] flex justify-center overflow-y-auto p-4',
            align === 'top' ? 'items-start pt-[12vh]' : 'items-center',
            backdropClassName || 'bg-scrim'
          )}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: reducedMotion ? 0 : 0.16 }}
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) onClose();
          }}
        >
          <Motion.div
            ref={panelRef}
            role="dialog"
            aria-modal="true"
            aria-label={ariaLabel}
            tabIndex={-1}
            variants={panelVariants}
            initial="initial"
            animate="animate"
            exit="exit"
            transition={MOTION_TRANSITION}
            className={cn(
              'relative my-auto w-full border border-line-strong bg-panel shadow-none outline-none',
              className
            )}
          >
            {children}
          </Motion.div>
        </Motion.div>
      )}
    </AnimatePresence>,
    document.body
  );
};
