// Arrow-key navigation for role="tablist" (WAI-ARIA tabs, automatic activation).
// Moves focus and selects the next tab; Home/End jump to the ends.
export const handleTabKeyDown = (event, ids, current, select, idFor) => {
  const keyMap = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };
  let next = null;
  const index = ids.indexOf(current);
  if (event.key in keyMap) next = ids[(index + keyMap[event.key] + ids.length) % ids.length];
  else if (event.key === 'Home') next = ids[0];
  else if (event.key === 'End') next = ids[ids.length - 1];
  if (next == null) return;
  event.preventDefault();
  select(next);
  document.getElementById(idFor(next))?.focus();
};
