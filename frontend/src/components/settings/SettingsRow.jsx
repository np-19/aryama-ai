import { cn } from '../../lib/cn';

export const SettingsRow = ({ title, titleId, description, className, children }) => (
  <div className={cn('settings-row', className)}>
    <div>
      <div id={titleId} className="settings-row-title">{title}</div>
      {description && <p>{description}</p>}
    </div>
    {children && <div className="settings-row-control">{children}</div>}
  </div>
);
