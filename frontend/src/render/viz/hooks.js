import { useId, useState } from 'react';

export function useChartId() {
  return `viz-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
}

// Selection shared by every chart: index or null, arrow keys / Home / End / Escape.
export function useSelection(count) {
  const [active, setActive] = useState(null);
  const current = active !== null && active < count ? active : null;
  const toggle = (i) => setActive((a) => (a === i ? null : i));
  function onKey(event) {
    switch (event.key) {
      case 'ArrowRight':
      case 'ArrowDown': setActive((i) => (i === null || i >= count ? 0 : (i + 1) % count)); break;
      case 'ArrowLeft':
      case 'ArrowUp': setActive((i) => (i === null || i >= count ? count - 1 : (i + count - 1) % count)); break;
      case 'Home': setActive(0); break;
      case 'End': setActive(count - 1); break;
      case 'Escape': setActive(null); return;
      default: return;
    }
    event.preventDefault();
  }
  return { active: current, toggle, onKey };
}

