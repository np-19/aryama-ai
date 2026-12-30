import type { HTMLAttributes } from 'react';
import { cn } from '../../lib/cn';

const TONES = {
  default: 'text-muted',
  subtle: 'text-note',
  strong: 'text-ink',
  warning: 'text-accent',
  onAccent: 'text-accent-ink'
} as const;

export type TagTone = keyof typeof TONES;

export interface TagProps extends HTMLAttributes<HTMLSpanElement> {
  tone?: TagTone;
}

export const Tag = ({ tone = 'default', className, children, ...props }: TagProps) => (
  <span
    className={cn(
      'inline-flex shrink-0 items-center gap-1 font-mono text-caption tabular-nums',
      TONES[tone] || TONES.default,
      className
    )}
    {...props}
  >
    {children}
  </span>
);

export const StatusTag = ({ status = 'completed' }: { status?: string }) => (
  <Tag tone={status === 'failed' ? 'warning' : 'strong'}>
    {status === 'running' && (
      <span aria-hidden="true" className="size-1 animate-pulse bg-current motion-reduce:animate-none" />
    )}
    {status}
  </Tag>
);
