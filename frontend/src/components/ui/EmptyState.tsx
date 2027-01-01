import type { ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';
import { cn } from '../../lib/cn';

export interface EmptyStateProps {
  icon?: LucideIcon;
  title?: string;
  description: ReactNode;
  action?: ReactNode;
  tone?: 'default' | 'error';
  framed?: boolean;
  className?: string;
}

export const EmptyState = ({
  icon: Icon,
  title,
  description,
  action,
  tone = 'default',
  framed = false,
  className,
}: EmptyStateProps) => (
  <div
    className={cn(
      'ui-empty-state',
      framed && 'ui-empty-state--framed',
      className,
    )}
    data-tone={tone}
    role={tone === 'error' ? 'alert' : undefined}
  >
    {Icon && <Icon aria-hidden="true" className="ui-empty-state-icon" />}
    <div className="ui-empty-state-body">
      {title && <h3 className="ui-empty-state-title">{title}</h3>}
      <div className="ui-empty-state-description">{description}</div>
      {action && <div className="ui-empty-state-action">{action}</div>}
    </div>
  </div>
);
