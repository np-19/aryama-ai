import { useCallback, useRef, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { useChatStore } from '../../store/useChatStore';
import { useDismiss } from '../../hooks/useDismiss';
import { cn } from '../../lib/cn';
import { Button } from '../ui/Button';
import { MenuItem, MenuPopover } from '../ui/Menu';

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
  const personalized = useChatStore((state) => state.temporaryPersonalized);
  const setPersonalized = useChatStore((state) => state.setTemporaryPersonalized);
  const current = TEMPORARY_MODES.find((mode) => mode.personalized === personalized);
  const close = useCallback(() => setOpen(false), []);
  useDismiss(containerRef, open, close);

  return (
    <div className="relative" ref={containerRef}>
      <Button
        variant="ghost"
        size="xs"
        mono
        onClick={() => setOpen((value) => !value)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Temporary chat: ${current.label}`}
        title={current.detail}
        className="max-sm:px-1.5"
      >
        <span className="hidden sm:inline">{current.label}</span>
        <ChevronDown className={cn('transition-transform', open && 'rotate-180')} />
      </Button>

      <MenuPopover
        open={open}
        placement="down"
        role="menu"
        aria-label="Temporary chat personalization"
        className="sm:w-72"
      >
        {TEMPORARY_MODES.map((mode) => {
          const selected = mode.personalized === personalized;
          return (
            <MenuItem
              key={mode.label}
              role="menuitemradio"
              aria-checked={selected}
              selected={selected}
              label={mode.label}
              detail={mode.detail}
              onClick={() => {
                setPersonalized(mode.personalized);
                setOpen(false);
              }}
            />
          );
        })}
      </MenuPopover>
    </div>
  );
};
