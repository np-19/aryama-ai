import type { ReactNode } from 'react';
import { cn } from '../../lib/cn';

interface WorkbenchProps {
  children: ReactNode;
  className?: string;
}

export const Workbench = ({ children, className }: WorkbenchProps) => (
  <div className="page-scroll">
    <div className={cn('workbench', className)}>{children}</div>
  </div>
);

export const WorkbenchHeader = ({
  title,
  icon,
  description,
  actions,
  hideTitle = false,
  children
}: {
  title: string;
  icon?: ReactNode;
  description?: string;
  actions?: ReactNode;
  hideTitle?: boolean;
  children?: ReactNode;
}) => (
  <header className={cn('workbench-head', hideTitle && 'workbench-head--compact')}>
    <div className="workbench-head-line">
      <div className="workbench-heading">
        {!hideTitle && (
          <div className="workbench-title-line">
            <h1>{title}</h1>
            {icon && <span className="workbench-heading-icon" aria-hidden="true">{icon}</span>}
          </div>
        )}
        {description && <p>{description}</p>}
      </div>
      {actions && <div className="workbench-actions">{actions}</div>}
    </div>
    {children}
  </header>
);
