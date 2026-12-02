import { cn } from '../../lib/cn';

// The one small mono label: statuses, source kinds, engines, LIVE, counts.
// With onClick it renders as a button (e.g. inline citations).

const TONES = {
  default: 'border-line text-muted',
  subtle: 'border-line text-note',
  strong: 'border-line-strong text-ink',
  raised: 'border-line-strong bg-raised text-ink',
  inverse: 'border-ink bg-inverse text-inverse-ink',
  dashed: 'border-dashed border-ink text-ink',
  warning: 'border-warning text-warning',
  onAccent: 'border-accent-ink/60 text-accent-ink'
};

const STATUS_TONE = { running: 'inverse', completed: 'strong', failed: 'dashed' };

export const Tag = ({ tone = 'default', className, children, onClick, ...props }) => {
  const classes = cn(
    'inline-flex h-4 shrink-0 items-center gap-1 rounded-bench border px-1 font-mono text-caption uppercase leading-none tracking-[0.08em]',
    TONES[tone] || TONES.default,
    onClick && 'transition-colors hover:border-ink hover:bg-hover',
    className
  );
  if (onClick) {
    return (
      <button type="button" onClick={onClick} className={classes} {...props}>
        {children}
      </button>
    );
  }
  return (
    <span className={classes} {...props}>
      {children}
    </span>
  );
};

export const StatusTag = ({ status = 'completed' }) => (
  <Tag tone={STATUS_TONE[status] || 'strong'}>
    {status === 'running' && <span className="size-1 animate-pulse bg-current" />}
    {status}
  </Tag>
);
