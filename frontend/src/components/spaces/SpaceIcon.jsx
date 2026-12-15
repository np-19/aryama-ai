import { getSpaceIcon } from '../../lib/spaceIcons';

export const SpaceIcon = ({ name, className }) => {
  const { Icon } = getSpaceIcon(name);
  return <Icon aria-hidden="true" className={className} />;
};
