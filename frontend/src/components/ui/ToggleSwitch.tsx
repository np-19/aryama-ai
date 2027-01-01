import { useId } from 'react';

export interface ToggleSwitchProps {
  checked?: boolean;
  onChange: (checked: boolean) => void;
  label?: string;
  description?: string;
  id?: string;
  ariaLabel?: string;
  disabled?: boolean;
}

export const ToggleSwitch = ({
  checked,
  onChange,
  label,
  description,
  id,
  ariaLabel,
  disabled = false
}: ToggleSwitchProps) => {
  const generatedId = useId();
  const controlId = id ?? generatedId;
  const descriptionId = `${generatedId}-description`;

  return (
    <div className="ui-switch-row">
      {label ? (
        <div className="min-w-0 flex-1">
          <label htmlFor={controlId} className="block cursor-pointer text-small font-semibold text-ink">
            {label}
          </label>
          {description && <p id={descriptionId} className="mt-0.5 text-small leading-snug text-muted">{description}</p>}
        </div>
      ) : null}
      <button
        id={controlId}
        type="button"
        role="switch"
        aria-checked={Boolean(checked)}
        aria-label={label ? undefined : ariaLabel}
        aria-describedby={label && description ? descriptionId : undefined}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className="ui-switch"
      >
        <span aria-hidden="true" className="ui-switch-track">
          <span className="ui-switch-thumb" />
        </span>
      </button>
    </div>
  );
};
