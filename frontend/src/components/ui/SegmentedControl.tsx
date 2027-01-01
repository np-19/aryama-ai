import type { ComponentType } from 'react';
import { cn } from '../../lib/cn';
import { Tag } from './Tag';

// The one "pick one of a few" control: theme, palettes, memory views.
// options: [{ value, label, icon?, badge?, ariaLabel? }]. Labels hide below sm when an
// option has an icon (iconOnlyOnPhone). Sized to its content; pass a width only to fill.

export interface SegmentedOption<T extends string = string> {
  value: T;
  label: string;
  icon?: ComponentType<{ className?: string }>;
  badge?: string | number;
  ariaLabel?: string;
}

export interface SegmentedControlProps<T extends string = string> {
  options: ReadonlyArray<SegmentedOption<T>>;
  value: T;
  onChange: (value: T) => void;
  ariaLabel?: string;
  ariaLabelledBy?: string;
  iconOnlyOnPhone?: boolean;
  className?: string;
}

export const SegmentedControl = <T extends string = string>({
  options,
  value,
  onChange,
  ariaLabel,
  ariaLabelledBy,
  iconOnlyOnPhone = true,
  className
}: SegmentedControlProps<T>) => (
  <div
    role="group"
    aria-label={ariaLabel}
    aria-labelledby={ariaLabelledBy}
    className={cn('ui-segments', className)}
  >
    {options.map((option) => {
      const Icon = option.icon;
      const active = value === option.value;
      return (
        <button
          key={option.value}
          type="button"
          aria-pressed={active}
          aria-label={option.ariaLabel ?? (Icon && iconOnlyOnPhone ? option.label : undefined)}
          title={option.ariaLabel}
          onClick={() => onChange(option.value)}
          className="ui-segment"
        >
          {Icon && <Icon className="size-3.5 shrink-0" />}
          <span className={cn(Icon && iconOnlyOnPhone && 'hidden sm:inline')}>{option.label}</span>
          {option.badge != null ? (
            <Tag tone={active ? 'strong' : 'warning'}>{option.badge}</Tag>
          ) : null}
        </button>
      );
    })}
  </div>
);
