import { useId } from 'react';
import { getSpaceIcon, SPACE_ICONS } from '../../lib/spaceIcons';
import { SpaceIcon } from './SpaceIcon';

export interface SpaceIconPickerProps {
  value?: string | null;
  onChange: (iconId: string) => void;
}

export const SpaceIconPicker = ({ value, onChange }: SpaceIconPickerProps) => {
  const name = useId();
  const selected = getSpaceIcon(value);

  return (
    <fieldset className="space-icon-picker min-w-0">
      <legend className="workspace-field-label">Space icon</legend>
      <p className="study-icon-current"><span aria-hidden="true">Selected: </span>{selected.label}</p>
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
              <SpaceIcon name={option.id} />
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
};
