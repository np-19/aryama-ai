import { Modal } from '../ui/Modal';
import { Kbd } from '../ui/Kbd';
import { useUIStore } from '../../store/useUIStore';
import { useAuthStore } from '../../store/useAuthStore';
import { keys } from '../../lib/keys';

const GROUPS = [
  {
    label: 'Navigation',
    items: [
      { keys: keys('mod', 'K'), label: 'Search chats and commands' },
      { keys: keys('mod', 'B'), label: 'Toggle sidebar' },
      { keys: keys('mod', 'J'), label: 'Toggle inspector' },
      { keys: keys('mod', 'shift', 'O'), label: 'New chat' }
    ]
  },
  {
    label: 'Composer',
    items: [
      { keys: ['Enter'], label: 'Send message' },
      { keys: keys('shift', 'Enter'), label: 'New line' },
      { keys: ['Esc'], label: 'Stop the reply, or close the open panel' }
    ]
  },
  {
    label: 'Help',
    items: [{ keys: keys('mod', '/'), label: 'Open this shortcut sheet' }]
  }
];

export const ShortcutsOverlay = () => {
  const open = useUIStore((state) => state.shortcutsOpen);
  const closeShortcuts = useUIStore((state) => state.closeShortcuts);
  const authenticated = useAuthStore(
    (state) => state.status === 'authenticated' && Boolean(state.token)
  );

  const groups = authenticated
    ? [
        ...GROUPS.slice(0, 2),
        {
          label: 'Account',
          items: [{ keys: keys('mod', ','), label: 'Open settings' }]
        },
        GROUPS[2]
      ]
    : GROUPS;

  return (
    <Modal
      open={open}
      onClose={closeShortcuts}
      ariaLabel="Keyboard shortcuts"
      align="top"
      className="max-w-lg p-0"
    >
      <div className="flex items-center justify-between border-b border-line px-4 py-3">
        <div>
          <p className="label">Reference</p>
          <h2 className="mt-1 text-title font-semibold tracking-[-0.02em]">
            Keyboard shortcuts
          </h2>
        </div>
        <button
          type="button"
          onClick={closeShortcuts}
          className="flex size-7 items-center justify-center text-muted hover:bg-hover hover:text-ink"
          aria-label="Close shortcuts"
        >
          ✕
        </button>
      </div>

      <div className="max-h-[70vh] overflow-y-auto p-4">
        {groups.map((group) => (
          <section key={group.label} className="mb-5 last:mb-0">
            <p className="label border-b border-line pb-1.5">{group.label}</p>
            <dl className="mt-2 space-y-1.5">
              {group.items.map((item) => (
                <div
                  key={item.label}
                  className="flex items-center justify-between gap-4 py-0.5"
                >
                  <dt className="text-small text-muted">{item.label}</dt>
                  <dd className="flex shrink-0 items-center gap-1">
                    {item.keys.map((key) => (
                      <Kbd key={key}>{key}</Kbd>
                    ))}
                  </dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>

      <div className="border-t border-line px-4 py-2 font-mono text-caption uppercase tracking-[0.12em] text-note">
        Esc to close
      </div>
    </Modal>
  );
};
