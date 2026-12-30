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
    className={cn('inline-grid grid-flow-col auto-cols-fr gap-0 overflow-hidden rounded-bench border border-line bg-raised p-0', className)}
  >
    {options.map((option) => {
      const Icon = option.icon;
      const active = value === option.value;
      return (
        <button
          key={option.value}
          type="button"
          aria-pressed={active}
          aria-label={option.ariaLabel}
          title={option.ariaLabel}
          onClick={() => onChange(option.value)}
          className={cn(
            'flex h-7 flex-1 items-center justify-center gap-1.5 rounded-none border-0 px-2 font-mono text-caption uppercase tracking-[0.1em] transition-colors sm:px-2.5',
            active
              ? 'bg-accent-fill text-accent-fill-ink'
              : 'text-muted hover:bg-hover hover:text-ink'
          )}
        >
          {Icon && <Icon className="size-3.5 shrink-0" />}
          <span className={cn(Icon && iconOnlyOnPhone && 'hidden sm:inline')}>{option.label}</span>
          {option.badge ? (
            <Tag tone={active ? 'onAccent' : 'warning'}>{option.badge}</Tag>
          ) : null}
        </button>
      );
    })}
  </div>
);
