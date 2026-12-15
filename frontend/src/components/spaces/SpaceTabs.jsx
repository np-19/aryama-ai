import { Tabs } from '../ui/Tabs';

import { SPACE_SECTIONS } from '../../lib/spaceSections';

export const SpaceTabs = ({ value, onChange, idPrefix = 'space-section' }) => (
  <Tabs
    items={SPACE_SECTIONS}
    value={value}
    onChange={onChange}
    ariaLabel="Space sections"
    idPrefix={idPrefix}
    panelId={`${idPrefix}-panel`}
    className="workspace-tabs"
  />
);
