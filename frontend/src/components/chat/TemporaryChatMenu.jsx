import { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion as Motion } from 'framer-motion';
import { Check, ChevronDown } from 'lucide-react';
import { useChatStore } from '../../store/useChatStore';
import { cn } from '../../lib/cn';
import { MOTION_TRANSITION, fadeScale, useMotionSafe } from '../../lib/motion';

const TEMPORARY_MODES = [
  {
    personalized: true,
    label: 'Personalized',
    detail: 'Uses your saved memory, not earlier chats'
  },
  {
    personalized: false,
    label: 'Unpersonalized',
    detail: 'Ignores your memory (Space instructions still apply)'
  }
];

/** Top-bar choice for a temporary chat: may it read memory or not. */
export const TemporaryChatMenu = () => {
  const [open, setOpen] = useState(false);
  const containerRef = useRef(null);
  const reducedMotion = useMotionSafe();
  const personalized = useChatStore((state) => state.temporaryPersonalized);
  const setPersonalized = useChatStore((state) => state.setTemporaryPersonalized);
  const current = TEMPORARY_MODES.find((mode) => mode.personalized === personalized);

  useEffect(() => {
    if (!open) return undefined;
    const onPointer = (event) => {
      if (!containerRef.current?.contains(event.target)) setOpen(false);
    };
    const onKey = (event) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onPointer);
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('mousedown', onPointer);
      document.removeEventListener('keydown', onKey, true);
    };
  }, [open]);

  return (
    <div className="relative" ref={containerRef}>
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Temporary chat: ${current.label}`}
        title={current.detail}
        className={cn(
          'inline-flex h-7 items-center gap-1 px-1.5 font-mono text-caption uppercase tracking-[0.1em] transition-colors sm:px-2',
          open ? 'bg-hover text-ink' : 'text-muted hover:bg-hover hover:text-ink'
        )}
      >
        <span className="hidden sm:inline">{current.label}</span>
        <ChevronDown className={cn('size-3 transition-transform', open && 'rotate-180')} />
      </button>

      <AnimatePresence>
        {open && (
          <Motion.div
            key="temporary-menu"
            role="menu"
            aria-label="Temporary chat personalization"
            variants={fadeScale(reducedMotion, { y: 4, scale: 0.99 })}
            initial="initial"
            animate="animate"
            exit="exit"
            transition={MOTION_TRANSITION}
            className="fixed inset-x-2.5 top-10 z-50 border border-line bg-canvas p-1 sm:absolute sm:inset-x-auto sm:right-0 sm:top-auto sm:mt-1.5 sm:w-72"
          >
            {TEMPORARY_MODES.map((mode) => {
              const selected = mode.personalized === personalized;
              return (
                <button
                  key={mode.label}
                  type="button"
                  role="menuitemradio"
                  aria-checked={selected}
                  onClick={() => {
                    setPersonalized(mode.personalized);
                    setOpen(false);
                  }}
                  className={cn(
                    'flex w-full items-start justify-between gap-3 border-l-2 px-2.5 py-2 text-left transition-colors',
                    selected
                      ? 'border-accent bg-accent-tint'
                      : 'border-transparent hover:bg-hover'
                  )}
                >
                  <span className="min-w-0">
                    <span className="block text-small font-medium text-ink">{mode.label}</span>
                    <span className="mt-0.5 block text-small text-muted">{mode.detail}</span>
                  </span>
                  {selected && <Check className="mt-0.5 size-3.5 shrink-0 text-accent" />}
                </button>
              );
            })}
          </Motion.div>
        )}
      </AnimatePresence>
    </div>
  );
};
