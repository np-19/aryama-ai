import type { ComponentType, ReactNode } from 'react';
import { X } from 'lucide-react';
import { useIsMobile } from '../../hooks/useIsMobile';
import { handleTabKeyDown } from '../../lib/tabs';
import { IconButton } from '../ui/IconButton';
import { PlainButton } from '../ui/ListRow';
import { Modal } from '../ui/Modal';

export interface SettingsTabItem {
  id: string;
  label: string;
  icon?: ComponentType<{ 'aria-hidden'?: boolean; className?: string }>;
  description?: string;
}

export interface TabbedSettingsDialogProps {
  open: boolean;
  title: string;
  icon: ComponentType<{ 'aria-hidden'?: boolean; className?: string }>;
  onClose: () => void;
  tabs: SettingsTabItem[];
  activeTab: string;
  onTabChange: (tabId: string) => void;
  idPrefix: string;
  children?: ReactNode;
}

export const TabbedSettingsDialog = ({
  open,
  title,
  icon: SettingsIcon,
  onClose,
  tabs,
  activeTab,
  onTabChange,
  idPrefix,
  children,
}: TabbedSettingsDialogProps) => {
  const isMobile = useIsMobile();
  const tab = tabs.find((item) => item.id === activeTab) ?? tabs[0];
  const closeLabel = `Close ${title.toLowerCase()}`;
  const tabId = (id: string) => `${idPrefix}-tab-${id}`;
  const panelId = (id: string) => `${idPrefix}-panel-${id}`;
  const ids = tabs.map(({ id }) => id);

  return (
    <Modal
      open={open}
      align={isMobile ? 'fullscreen' : 'center'}
      onClose={onClose}
      ariaLabel={title}
      className="settings-workbench"
    >
      <header className="settings-titlebar">
        <SettingsIcon aria-hidden={true} />
        <h2>{title}</h2>
        <IconButton size="lg" label={closeLabel} onClick={onClose}>
          <X aria-hidden="true" />
        </IconButton>
      </header>
      <div className="settings-workbench-body">
        <aside className="settings-index">
          <div
            className="settings-index-list"
            role="tablist"
            aria-label={`${title} sections`}
            aria-orientation={isMobile ? 'horizontal' : 'vertical'}
          >
            {tabs.map(({ id, label, icon: Icon }) => (
              <PlainButton
                key={id}
                id={tabId(id)}
                role="tab"
                aria-selected={id === tab.id}
                aria-controls={panelId(id)}
                tabIndex={id === tab.id ? 0 : -1}
                onClick={() => onTabChange(id)}
                onKeyDown={(event) => {
                  const crossAxis = isMobile
                    ? ['ArrowUp', 'ArrowDown']
                    : ['ArrowLeft', 'ArrowRight'];
                  if (!crossAxis.includes(event.key)) handleTabKeyDown(event, ids, id, onTabChange, tabId);
                }}
              >
                {Icon && <Icon aria-hidden={true} />}
                <span>{label}</span>
              </PlainButton>
            ))}
          </div>
        </aside>
        {tabs.map(({ id }) => (
          <div
            key={id}
            id={panelId(id)}
            role="tabpanel"
            aria-labelledby={tabId(id)}
            hidden={id !== tab.id}
            tabIndex={0}
            className="settings-workspace"
          >
            {id === tab.id && children}
          </div>
        ))}
      </div>
    </Modal>
  );
};
