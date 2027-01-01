import { Tabs } from '../ui/Tabs';
import { SPACE_SECTIONS } from '../../lib/spaceSections';

export interface SpaceTabsProps {
  value: string;
  onChange: (value: string) => void;
  idPrefix?: string;
}

export const SpaceTabs = ({ value, onChange, idPrefix = 'space-section' }: SpaceTabsProps) => (
  <Tabs
    items={SPACE_SECTIONS}
    value={value}
    onChange={onChange}
    ariaLabel="Space sections"
    idPrefix={idPrefix}
    panelId={`${idPrefix}-panel`}
    className="workbench-tabs"
  />
);
