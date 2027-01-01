import type { ComponentType } from 'react';
import { cn } from '../../lib/cn';
import { PlainButton } from '../ui/ListRow';

interface Choice<T> {
  value: T;
  label: string;
  icon?: ComponentType<{ 'aria-hidden'?: boolean }>;
  ariaLabel?: string;
  badge?: number;
}

interface SettingsChoicesProps<T> {
  label: string;
  value: T;
  options: ReadonlyArray<Choice<T>>;
  onChange: (value: T) => void;
  className?: string;
}

export const SettingsChoices = <T extends string>({
  label, value, options, onChange, className,
}: SettingsChoicesProps<T>) => (
  <div className={cn('settings-choices', className)} role="group" aria-label={label}>
    {options.map(({ value: option, label: text, icon: Icon, ariaLabel, badge }) => (
      <PlainButton key={option} aria-pressed={value === option} aria-label={ariaLabel}
        onClick={() => onChange(option)}>
        {Icon && <Icon aria-hidden={true} />}
        {text}
        {Boolean(badge) && <span className="settings-choice-count">{badge}</span>}
      </PlainButton>
    ))}
  </div>
);
