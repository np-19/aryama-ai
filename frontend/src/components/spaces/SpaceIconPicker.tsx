import { useId } from 'react';
import { getSpaceIcon, SPACE_ICONS } from '../../lib/spaceIcons';

export interface SpaceIconPickerProps {
  value?: string | null;
  onChange: (iconId: string) => void;
}

export const SpaceIconPicker = ({ value, onChange }: SpaceIconPickerProps) => {
  const name = useId();
  const selected = getSpaceIcon(value);

  return (
    <fieldset className="space-icon-picker min-w-0">
      <legend className="sr-only">Space icon</legend>
      <div className="mb-2 flex items-baseline justify-between gap-2" aria-hidden="true">
        <span className="workspace-field-label">Space icon</span>
        <span className="workspace-field-hint">{selected.label}</span>
      </div>
      <div className="space-icon-options">
        {SPACE_ICONS.map((option) => (
          <label className="space-icon-option" key={option.id} title={option.label}>
            <input
              type="radio"
              name={name}
              value={option.id}
              aria-label={option.label}
              checked={option.id === selected.id}
              onChange={() => onChange(option.id)}
              className="sr-only"
            />
            <span className="space-icon-tile">
              <option.Icon aria-hidden="true" />
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
};
