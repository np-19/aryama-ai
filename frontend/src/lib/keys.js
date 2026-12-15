// Shortcut labels that match the platform: ⌘ / ⇧ on Apple devices, Ctrl / Shift
// elsewhere. AppShell accepts either Ctrl or ⌘, so only the labels differ.
export const isMac =
  typeof navigator !== 'undefined' &&
  /Mac|iPhone|iPad|iPod/i.test(navigator.userAgentData?.platform || navigator.platform || '');

export const MOD = isMac ? '⌘' : 'Ctrl';
export const SHIFT = isMac ? '⇧' : 'Shift';

const KEY_LABEL = { mod: MOD, shift: SHIFT };

/** Keys as an array of labels, e.g. keys('mod', 'shift', 'O') → ['Ctrl', 'Shift', 'O']. */
export const keys = (...parts) => parts.map((part) => KEY_LABEL[part] || part);

/** One string for a hint or title, e.g. shortcut('mod', 'K') → '⌘K' or 'Ctrl+K'. */
export const shortcut = (...parts) => keys(...parts).join(isMac ? '' : '+');

/** Window event that asks the composer's model picker to open. */
export const OPEN_MODEL_SELECTOR_EVENT = 'aryama:open-model-selector';
