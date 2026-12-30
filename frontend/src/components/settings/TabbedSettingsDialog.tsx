import type { ComponentType, ReactNode } from 'react';
import { useIsMobile } from '../../hooks/useIsMobile';
import { DialogHeader } from '../ui/DialogHeader';
import { Modal } from '../ui/Modal';
import { Tabs } from '../ui/Tabs';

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
  icon,
  onClose,
  tabs,
  activeTab,
  onTabChange,
  idPrefix,
  children,
}: TabbedSettingsDialogProps) => {
  const isMobile = useIsMobile();
  const tab = tabs.find((item) => item.id === activeTab) ?? tabs[0];
  const panelId = `${idPrefix}-panel`;

  return (
    <Modal
      open={open}
      align={isMobile ? 'fullscreen' : 'center'}
      onClose={onClose}
      ariaLabel={title}
      className="settings-dialog"
    >
      <DialogHeader title={title} icon={icon} closeLabel={`Close ${title.toLowerCase()}`} onClose={onClose} />
      <div className="settings-layout">
        <Tabs
          variant="nav"
          items={tabs}
          value={tab.id}
          onChange={onTabChange}
          idPrefix={`${idPrefix}-tab`}
          panelId={panelId}
          ariaLabel={`${title} sections`}
          className="settings-tabs"
        />
        <div key={tab.id} id={panelId} role="tabpanel" aria-labelledby={`${idPrefix}-tab-${tab.id}`} tabIndex={0} className="settings-panel motion-content">
          <div className="settings-page">
            <header className="settings-page-heading">
              <h3>{tab.label}</h3>
              <p>{tab.description}</p>
            </header>
            {children}
          </div>
        </div>
      </div>
    </Modal>
  );
};
