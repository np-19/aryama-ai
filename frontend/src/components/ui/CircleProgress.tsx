import { cn } from '../../lib/cn';

export interface CircleProgressProps {
  value?: number | null;
  size?: number;
  strokeWidth?: number;
  label?: string;
  className?: string;
}

export const CircleProgress = ({
  value = null,
  size = 16,
  strokeWidth = 2,
  label,
  className
}: CircleProgressProps) => {
  const determinate = typeof value === 'number' && Number.isFinite(value);
  const clamped = determinate ? Math.min(100, Math.max(0, value)) : 0;
  const r = (size - strokeWidth) / 2;
  const c = 2 * Math.PI * r;
  const center = size / 2;

  return (
    <span className={cn('ui-progress inline-grid shrink-0 place-items-center', className)}>
      <svg
        width={size}
        height={size}
        viewBox={`0 0 ${size} ${size}`}
        aria-hidden="true"
        className={cn(!determinate && 'animate-spin motion-reduce:animate-none')}
      >
        <circle
          cx={center}
          cy={center}
          r={r}
          fill="none"
          stroke="currentColor"
          strokeWidth={strokeWidth}
          className="ui-progress-track"
        />
        <circle
          cx={center}
          cy={center}
          r={r}
          fill="none"
          stroke="currentColor"
          strokeWidth={strokeWidth}
          strokeLinecap="butt"
          strokeDasharray={determinate ? c : `${c * 0.36} ${c * 0.64}`}
          strokeDashoffset={determinate ? c * (1 - clamped / 100) : undefined}
          transform={determinate ? `rotate(-90 ${center} ${center})` : undefined}
          className="ui-progress-value"
        />
      </svg>
      {label &&
        (determinate ? (
          <progress className="sr-only" value={clamped} max={100} aria-label={label} />
        ) : (
          <span role="status" className="sr-only">
            {label}
          </span>
        ))}
    </span>
  );
};
