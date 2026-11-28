import { cn } from '../../lib/cn';

export const ToggleSwitch = ({ checked, onChange, label, description, id }) => (
  <div className="flex items-start justify-between gap-3 py-1.5">
    <div className="min-w-0 flex-1">
      <label
        htmlFor={id}
        className="block cursor-pointer text-small font-medium text-ink"
      >
        {label}
      </label>
      {description && (
        <p className="mt-0.5 text-small leading-4 text-muted">{description}</p>
      )}
    </div>
    <button
      id={id}
      type="button"
      role="switch"
      aria-checked={Boolean(checked)}
      onClick={() => onChange(!checked)}
      className={cn(
        'relative mt-0.5 inline-flex h-5 w-9 shrink-0 items-center border transition-colors',
        checked
          ? 'border-ink bg-inverse'
          : 'border-line-strong bg-raised hover:border-ink'
      )}
    >
      <span
        className={cn(
          'inline-block size-3.5 transition-transform',
          checked
            ? 'translate-x-4 bg-inverse-ink'
            : 'translate-x-0.5 bg-muted'
        )}
      />
    </button>
  </div>
);
