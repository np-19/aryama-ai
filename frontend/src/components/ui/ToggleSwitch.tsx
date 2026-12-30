import { cn } from '../../lib/cn';

export interface ToggleSwitchProps {
  checked?: boolean;
  onChange: (checked: boolean) => void;
  label?: string;
  description?: string;
  id?: string;
  ariaLabel?: string;
  disabled?: boolean;
}

// `label` is shown next to the switch. When the switch sits beside its own heading,
// leave `label` out and pass `ariaLabel` so screen readers still get a name.
export const ToggleSwitch = ({
  checked,
  onChange,
  label,
  description,
  id,
  ariaLabel,
  disabled = false
}: ToggleSwitchProps) => (
  <div className="flex items-start justify-between gap-3 py-1.5">
    {label ? (
      <div className="min-w-0 flex-1">
        <label htmlFor={id} className="block cursor-pointer text-small font-medium text-ink">
          {label}
        </label>
        {description && <p className="mt-0.5 text-small leading-4 text-muted">{description}</p>}
      </div>
    ) : null}
    <button
      id={id}
      type="button"
      role="switch"
      aria-checked={Boolean(checked)}
      aria-label={label ? undefined : ariaLabel}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn(
        'relative mt-0.5 inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-colors disabled:cursor-not-allowed disabled:opacity-50',
        checked ? 'border-accent bg-accent' : 'border-line-strong bg-raised hover:border-ink'
      )}
    >
      <span
        className={cn(
          'inline-block size-3.5 rounded-full transition-transform',
          checked ? 'translate-x-4 bg-accent-ink' : 'translate-x-0.5 bg-muted'
        )}
      />
    </button>
  </div>
);
