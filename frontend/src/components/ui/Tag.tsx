import type { HTMLAttributes } from 'react';
import { cn } from '../../lib/cn';

export type TagTone = 'default' | 'subtle' | 'strong' | 'warning' | 'onAccent';

export interface TagProps extends HTMLAttributes<HTMLSpanElement> {
  tone?: TagTone;
}

export const Tag = ({ tone = 'default', className, children, ...props }: TagProps) => (
  <span
    className={cn('ui-tag', className)}
    data-tone={tone}
    {...props}
  >
    {children}
  </span>
);

export const StatusTag = ({ status = 'completed' }: { status?: string }) => (
  <Tag tone={status === 'failed' ? 'warning' : 'strong'}>
    {status === 'running' && (
      <span aria-hidden="true" className="ui-tag-indicator" />
    )}
    {status}
  </Tag>
);
