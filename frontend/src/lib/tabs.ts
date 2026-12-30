import type { KeyboardEvent } from 'react';

// Arrow-key navigation for role="tablist" (WAI-ARIA tabs, automatic activation).
// Moves focus and selects the next tab; Home/End jump to the ends.
export const handleTabKeyDown = <T extends string>(
  event: KeyboardEvent<HTMLElement>,
  ids: readonly T[],
  current: T,
  select: (id: T) => void,
  idFor: (id: T) => string
): void => {
  const keyMap: Record<string, number> = {
    ArrowRight: 1,
    ArrowDown: 1,
    ArrowLeft: -1,
    ArrowUp: -1
  };
  let next: T | null = null;
  const index = ids.indexOf(current);
  if (event.key in keyMap) next = ids[(index + keyMap[event.key] + ids.length) % ids.length];
  else if (event.key === 'Home') next = ids[0];
  else if (event.key === 'End') next = ids[ids.length - 1];
  if (next == null) return;
  event.preventDefault();
  select(next);
  document.getElementById(idFor(next))?.focus();
};
