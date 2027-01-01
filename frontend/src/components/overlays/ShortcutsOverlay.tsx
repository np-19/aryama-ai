import { Keyboard } from 'lucide-react';
import { Modal } from '../ui/Modal';
import { DialogHeader } from '../ui/DialogHeader';
import { Kbd } from '../ui/Kbd';
import { useUIStore } from '../../store/useUIStore';
import { useAuthStore } from '../../store/useAuthStore';
import { keys } from '../../lib/keys';

interface ShortcutItem {
  keys: string[];
  label: string;
}

interface ShortcutGroup {
  label: string;
  items: ShortcutItem[];
}

const GROUPS: ShortcutGroup[] = [
  {
    label: 'Navigation',
    items: [
      { keys: keys('mod', 'K'), label: 'Search Spaces, chats, and commands' },
      { keys: keys('mod', 'B'), label: 'Open or close navigation on small screens' },
      { keys: keys('mod', 'J'), label: 'Toggle inspector' },
      { keys: keys('mod', 'shift', 'O'), label: 'Quick Chat' },
      { keys: keys('mod', 'shift', 'M'), label: 'Switch model' }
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

  const groups: ShortcutGroup[] = authenticated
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
      className="workspace-shortcuts"
    >
      <DialogHeader title="Keyboard shortcuts" icon={Keyboard} closeLabel="Close shortcuts" onClose={closeShortcuts} />

      <div className="workspace-shortcuts-body">
        {groups.map((group) => (
          <section key={group.label} className="workspace-shortcut-group">
            <h3>{group.label}</h3>
            <dl>
              {group.items.map((item) => (
                <div
                  key={item.label}
                  className="workspace-shortcut-row"
                >
                  <dt>{item.label}</dt>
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

      <footer className="workspace-dialog-footer workspace-shortcuts-footer">
        <span><Kbd>Esc</Kbd> Close</span>
      </footer>
    </Modal>
  );
};
