import type { ComponentType } from 'react';
import { cn } from '../../lib/cn';
import { handleTabKeyDown } from '../../lib/tabs';

// The one tab strip (WAI-ARIA tabs, arrow keys move and select).
//   variant "bar": segmented tabs for the inspector
//   variant "nav": section list, a row on phones and a column from sm up (settings)
// items: [{ id, label, count? }]. Tab ids are `${idPrefix}-${id}`.

export interface TabItem<T extends string = string> {
  id: T;
  label: string;
  count?: number;
  icon?: ComponentType<{ 'aria-hidden'?: boolean; className?: string }>;
}

export interface TabsProps<T extends string = string> {
  items: ReadonlyArray<TabItem<T>>;
  value: T;
  onChange: (id: T) => void;
  idPrefix: string;
  panelId: string;
  ariaLabel?: string;
  variant?: 'bar' | 'nav';
  className?: string;
}

export const Tabs = <T extends string = string>({
  items,
  value,
  onChange,
  idPrefix,
  panelId,
  ariaLabel,
  variant = 'bar',
  className
}: TabsProps<T>) => {
  const ids = items.map((item) => item.id);
  const idFor = (id: string) => `${idPrefix}-${id}`;
  return (
    <div
      role="tablist"
      aria-label={ariaLabel}
      className={cn(
        variant === 'nav'
          ? 'flex shrink-0 flex-row gap-1 overflow-x-auto border-b border-line bg-raised p-2 sm:w-[170px] sm:flex-col sm:border-b-0 sm:border-r'
          : 'mx-4 mb-3 grid shrink-0 grid-flow-col auto-cols-fr gap-1 rounded-surface border border-line bg-hover p-1',
        className
      )}
    >
      {items.map((item) => {
        const active = value === item.id;
        const Icon = item.icon;
        return (
          <button
            key={item.id}
            id={idFor(item.id)}
            type="button"
            role="tab"
            aria-selected={active}
            aria-controls={panelId}
            tabIndex={active ? 0 : -1}
            onClick={() => onChange(item.id)}
            onKeyDown={(event) => handleTabKeyDown(event, ids, value, onChange, idFor)}
            className={cn(
              'ui-row flex min-w-0 items-center justify-center gap-1.5 text-small font-medium text-muted',
              variant === 'nav' ? 'flex-1 px-3 py-2 sm:flex-initial sm:justify-start' : 'px-3 py-1.5'
            )}
          >
            {Icon && <Icon aria-hidden={true} className="size-3.5 shrink-0" />}
            <span className="truncate">{item.label}</span>
            {(item.count ?? 0) > 0 && (
              <span
                className={cn(
                  'text-caption tabular-nums',
                  active ? 'text-accent-ink' : 'text-note'
                )}
              >
                {item.count}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
};
