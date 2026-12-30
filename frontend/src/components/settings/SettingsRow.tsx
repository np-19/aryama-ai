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
  <div className={cn('settings-row', className)}>
    <div>
      <div id={titleId} className="settings-row-title">{title}</div>
      {description && <p>{description}</p>}
    </div>
    {children && <div className="settings-row-control">{children}</div>}
  </div>
);
