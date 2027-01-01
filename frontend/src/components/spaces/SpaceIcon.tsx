import { getSpaceIcon } from '../../lib/spaceIcons';

export interface SpaceIconProps {
  name?: string | null;
  className?: string;
}

export const SpaceIcon = ({ name, className }: SpaceIconProps) => {
  const { Icon } = getSpaceIcon(name);
  return <Icon aria-hidden="true" focusable="false" strokeWidth={1.85} className={className} />;
};
