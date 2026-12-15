import { useEffect, useLayoutEffect, useState } from 'react';

// Positioning and dismissal for ui/Floating panels (Select, DateField).

const EDGE = 8;

export function useAnchoredPosition(anchorRef, open, { width, gap = 4, height = 280 } = {}) {
  const [pos, setPos] = useState(null);

  useLayoutEffect(() => {
    if (!open) {
      setPos(null);
      return undefined;
    }
    const update = () => {
      const el = anchorRef.current;
      if (!el) return;
      const r = el.getBoundingClientRect();
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const below = vh - r.bottom - gap - EDGE;
      const above = r.top - gap - EDGE;
      const up = below < height && above > below;
      const maxWidth = vw - EDGE * 2;
      const panelWidth = Math.min(Math.max(width || 0, r.width), maxWidth);
      const next = {
        minWidth: Math.min(r.width, maxWidth),
        maxWidth,
        maxHeight: Math.max(120, up ? above : below)
      };
      if (up) next.bottom = vh - r.top + gap;
      else next.top = r.bottom + gap;
      if (r.left + panelWidth > vw - EDGE) {
        next.right = Math.min(vw - EDGE - panelWidth, Math.max(EDGE, vw - r.right));
      }
      else next.left = Math.max(EDGE, r.left);
      setPos(next);
    };
    update();
    window.addEventListener('resize', update);
    window.addEventListener('scroll', update, true);
    return () => {
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', update, true);
    };
  }, [anchorRef, open, width, gap, height]);

  return pos;
}

// Closes on a press outside every ref and on Escape. Escape is caught on window in the
// capture phase so an enclosing Modal (which listens on document) stays open.
export function useFloatingDismiss(refs, open, onClose) {
  useEffect(() => {
    if (!open) return undefined;
    const inside = (target) => refs.some((ref) => ref.current?.contains(target));
    const onPointer = (event) => {
      if (!inside(event.target)) onClose();
    };
    const onKey = (event) => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      event.preventDefault();
      onClose();
    };
    document.addEventListener('mousedown', onPointer);
    window.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('mousedown', onPointer);
      window.removeEventListener('keydown', onKey, true);
    };
    // refs are stable ref objects
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, onClose]);
}
