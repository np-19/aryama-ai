import { useId } from 'react';
import { getSpaceIcon, SPACE_ICONS } from '../../lib/spaceIcons';

export const SpaceIconPicker = ({ value, onChange }) => {
  const name = useId();
  const selected = getSpaceIcon(value);

  return (
    <fieldset className="space-icon-picker min-w-0">
      <legend className="label mb-1.5">Space icon</legend>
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
      <p className="mt-1.5 text-caption text-muted">{selected.label}</p>
    </fieldset>
  );
};
