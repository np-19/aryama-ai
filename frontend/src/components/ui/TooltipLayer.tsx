import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

// Replaces the browser's own `title` tooltip everywhere, so components keep writing a
// plain `title` (IconButton sets one from its label) and get the app's tooltip instead.
// Mounted once in App. On mouse hover it lifts the title off the element (which stops
// the native box), shows ours after a short delay, and puts the title back on leave.
// Moving between tooltipped controls shows the next one at once. Touch never shows one,
// matching the native behaviour. Frames are skipped (an iframe's title names the frame).

const SHOW_DELAY = 450;
const WARM_FOR = 400;
const GAP = 6;
const EDGE = 8;

interface ActiveTarget {
  el: Element;
  text: string;
}

interface TipState {
  text: string;
  rect: DOMRect;
}

interface TipPlacement {
  top: number;
  left: number;
}

const target = (node: EventTarget | null): Element | null => {
  const el = node instanceof Element ? node.closest('[title]') : null;
  if (!el || el.tagName === 'IFRAME' || el.tagName === 'IMG') return null;
  return el.getAttribute('title')?.trim() ? el : null;
};

export const TooltipLayer = () => {
  const [tip, setTip] = useState<TipState | null>(null);
  const [place, setPlace] = useState<TipPlacement | null>(null);
  const tipRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let current: ActiveTarget | null = null;
    let timer = 0;
    let watch = 0;
    let warmUntil = 0;

    const restore = () => {
      if (!current) return;
      const { el, text } = current;
      // React may have set a new title while we held it; keep that one.
      if (!el.hasAttribute('title')) el.setAttribute('title', text);
      current = null;
    };

    const hide = () => {
      window.clearTimeout(timer);
      window.clearInterval(watch);
      if (current) warmUntil = Date.now() + WARM_FOR;
      restore();
      setTip(null);
    };

    const show = () => {
      if (!current?.el.isConnected) return hide();
      setTip({ text: current.text, rect: current.el.getBoundingClientRect() });
      // Hide if the control disappears under the pointer (a deleted row, a closed menu).
      window.clearInterval(watch);
      watch = window.setInterval(() => {
        if (!current?.el.isConnected) hide();
      }, 250);
    };

    const onOver = (event: PointerEvent) => {
      if (event.pointerType === 'touch') return;
      const el = target(event.target);
      if (current && (el === current.el || (event.target instanceof Node && current.el.contains(event.target)))) return;
      if (current) hide();
      if (!el) return;
      const text = (el.getAttribute('title') || '').trim();
      el.removeAttribute('title');
      current = { el, text };
      if (Date.now() < warmUntil) show();
      else timer = window.setTimeout(show, SHOW_DELAY);
    };

    const onOut = (event: PointerEvent) => {
      if (!current) return;
      const next = event.relatedTarget;
      if (next instanceof Node && current.el.contains(next)) return;
      hide();
    };

    const dismiss = () => {
      if (current) hide();
    };

    document.addEventListener('pointerover', onOver, true);
    document.addEventListener('pointerout', onOut, true);
    document.addEventListener('pointerdown', dismiss, true);
    document.addEventListener('keydown', dismiss, true);
    window.addEventListener('scroll', dismiss, true);
    window.addEventListener('blur', dismiss);
    return () => {
      hide();
      document.removeEventListener('pointerover', onOver, true);
      document.removeEventListener('pointerout', onOut, true);
      document.removeEventListener('pointerdown', dismiss, true);
      document.removeEventListener('keydown', dismiss, true);
      window.removeEventListener('scroll', dismiss, true);
      window.removeEventListener('blur', dismiss);
    };
  }, []);

  // Above the control, centred; below it when there is no room; kept on screen.
  useLayoutEffect(() => {
    if (!tip || !tipRef.current) {
      setPlace(null);
      return;
    }
    const { width, height } = tipRef.current.getBoundingClientRect();
    const { rect } = tip;
    const above = rect.top - GAP - height;
    const top = above >= EDGE ? above : Math.min(rect.bottom + GAP, window.innerHeight - height - EDGE);
    const centre = rect.left + rect.width / 2 - width / 2;
    const left = Math.min(Math.max(EDGE, centre), window.innerWidth - width - EDGE);
    setPlace({ top, left });
  }, [tip]);

  if (!tip || typeof document === 'undefined') return null;
  return createPortal(
    <div
      ref={tipRef}
      role="tooltip"
      className="motion-content pointer-events-none fixed z-[100] max-w-[min(320px,calc(100vw-16px))] rounded-bench border border-line-strong bg-panel px-2 py-1 text-caption leading-4 break-words text-ink"
      style={place ? { top: place.top, left: place.left } : { top: -9999, left: -9999 }}
    >
      {tip.text}
    </div>,
    document.body
  );
};
