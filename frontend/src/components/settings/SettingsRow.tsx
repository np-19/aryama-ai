import type { ReactNode } from 'react';
import { cn } from '../../lib/cn';

export interface SettingsRowProps {
  title: ReactNode;
  titleId?: string;
  description?: ReactNode;
  className?: string;
  children?: ReactNode;
}

export const SettingsRow = ({ title, titleId, description, className, children }: SettingsRowProps) => (
  <div className={cn('settings-item', className)}>
    <div className="settings-item-heading">
      <span id={titleId}>{title}</span>
      {description && <p>{description}</p>}
    </div>
    {children && <div className="settings-item-control">{children}</div>}
  </div>
);
