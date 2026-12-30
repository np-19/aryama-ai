import { useEffect, useLayoutEffect, useState, type RefObject } from 'react';

// Positioning and dismissal for ui/Floating panels (Select, DateField).

const EDGE = 8;

export interface AnchoredPosition {
  minWidth: number;
  maxWidth: number;
  maxHeight: number;
  top?: number;
  bottom?: number;
  left?: number;
  right?: number;
}

export interface AnchoredPositionOptions {
  width?: number;
  gap?: number;
  height?: number;
}

export function useAnchoredPosition<T extends HTMLElement = HTMLElement>(
  anchorRef: RefObject<T | null>,
  open: boolean,
  { width, gap = 4, height = 280 }: AnchoredPositionOptions = {}
): AnchoredPosition | null {
  const [pos, setPos] = useState<AnchoredPosition | null>(null);

  useLayoutEffect(() => {
    if (!open) {
      setPos(null);
      return undefined;
    }
    const update = (): void => {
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
      const next: AnchoredPosition = {
        minWidth: Math.min(r.width, maxWidth),
        maxWidth,
        maxHeight: Math.max(120, up ? above : below)
      };
      if (up) next.bottom = vh - r.top + gap;
      else next.top = r.bottom + gap;
      if (r.left + panelWidth > vw - EDGE) {
        next.right = Math.min(vw - EDGE - panelWidth, Math.max(EDGE, vw - r.right));
      } else {
        next.left = Math.max(EDGE, r.left);
      }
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
export function useFloatingDismiss(
  refs: Array<RefObject<HTMLElement | null>>,
  open: boolean,
  onClose: () => void
): void {
  useEffect(() => {
    if (!open) return undefined;
    const inside = (target: Node | null): boolean =>
      refs.some((ref) => ref.current?.contains(target));
    const onPointer = (event: MouseEvent): void => {
      if (!inside(event.target as Node | null)) onClose();
    };
    const onKey = (event: KeyboardEvent): void => {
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
