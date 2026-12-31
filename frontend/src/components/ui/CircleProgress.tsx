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
    <span className={cn('relative inline-flex shrink-0 items-center justify-center', className)}>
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
          className="opacity-20"
        />
        <circle
          cx={center}
          cy={center}
          r={r}
          fill="none"
          stroke="currentColor"
          strokeWidth={strokeWidth}
          strokeLinecap="round"
          strokeDasharray={determinate ? c : `${c * 0.28} ${c * 0.72}`}
          strokeDashoffset={determinate ? c * (1 - clamped / 100) : undefined}
          transform={determinate ? `rotate(-90 ${center} ${center})` : undefined}
          className="text-accent transition-[stroke-dashoffset] duration-200 ease-out"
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
