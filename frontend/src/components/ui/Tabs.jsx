import { cn } from '../../lib/cn';
import { handleTabKeyDown } from '../../lib/tabs';

// The one tab strip (WAI-ARIA tabs, arrow keys move and select).
//   variant "bar": equal-width mono tabs with an accent underline (inspector)
//   variant "nav": section list, a row on phones and a column from sm up (settings)
// items: [{ id, label, count? }]. Tab ids are `${idPrefix}-${id}`.

const tabClass = (variant, active) =>
  variant === 'nav'
    ? cn(
        'flex flex-1 items-center justify-center border-b-2 border-transparent px-3.5 py-2.5 text-small font-medium transition-colors sm:flex-initial sm:justify-start sm:border-b-0 sm:border-r-2',
        active ? 'border-accent bg-accent-tint text-ink' : 'text-muted hover:bg-hover hover:text-ink'
      )
    : cn(
        'relative flex flex-1 items-center justify-center gap-1.5 font-mono text-caption uppercase tracking-[0.12em] transition-colors',
        active ? 'text-ink' : 'text-muted hover:bg-hover hover:text-ink'
      );

export const Tabs = ({ items, value, onChange, idPrefix, panelId, ariaLabel, variant = 'bar', className }) => {
  const ids = items.map((item) => item.id);
  const idFor = (id) => `${idPrefix}-${id}`;
  return (
    <div
      role="tablist"
      aria-label={ariaLabel}
      className={cn(
        variant === 'nav'
          ? 'flex shrink-0 flex-row overflow-x-auto border-b border-line bg-raised sm:w-[170px] sm:flex-col sm:border-b-0 sm:border-r'
          : 'flex min-w-0 flex-1',
        className
      )}
    >
      {items.map((item) => {
        const active = value === item.id;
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
            className={tabClass(variant, active)}
          >
            <span className="truncate">{item.label}</span>
            {item.count > 0 && (
              <span className="text-caption text-note">{String(item.count).padStart(2, '0')}</span>
            )}
            {variant === 'bar' && active && (
              <span className="absolute inset-x-0 bottom-0 h-0.5 bg-accent" />
            )}
          </button>
        );
      })}
    </div>
  );
};
