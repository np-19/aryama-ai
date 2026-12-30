import { useEffect, type RefObject } from 'react';

// Closes a popover on a click outside `ref` or on Escape (Escape is captured so an
// enclosing modal or drawer does not close too).
export const useDismiss = <T extends HTMLElement = HTMLElement>(
  ref: RefObject<T | null>,
  open: boolean,
  onClose: () => void
): void => {
  useEffect(() => {
    if (!open) return undefined;
    const onPointer = (event: MouseEvent): void => {
      if (!ref.current?.contains(event.target as Node | null)) onClose();
    };
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        onClose();
      }
    };
    document.addEventListener('mousedown', onPointer);
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('mousedown', onPointer);
      document.removeEventListener('keydown', onKey, true);
    };
  }, [ref, open, onClose]);
};
