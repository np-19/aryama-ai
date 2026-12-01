import { BlockFrame } from '../BlockFrame';
import { cn } from '../../lib/cn';

// ```stats — up to 4 columns (2 when the column is narrow), a mono label with a
// small colour square (--c1…--c4, hidden in the Mono palette, see .stat-mark in
// index.css), a large value and a muted note.

const COLS = { 1: '@[520px]:grid-cols-1', 2: '@[520px]:grid-cols-2', 3: '@[520px]:grid-cols-3' };

export const StatsBlock = ({ model, source, streaming }) => {
  const items = model.items || [];

  return (
    <BlockFrame
      kind="stats"
      title={model.title}
      status={items.length ? `${items.length} figures` : undefined}
      source={source}
      origin="model"
      streaming={streaming}
      empty={items.length === 0}
    >
      {items.length ? (
        <div className="@container">
          <dl
            className={cn(
              'm-0 grid grid-cols-2 gap-x-3',
              COLS[items.length] || '@[520px]:grid-cols-4'
            )}
          >
            {items.map((item, i) => (
              <div key={i} data-stat="" className="min-w-0 py-2.5 pr-3">
                <dt className="flex items-center gap-1.5 font-mono text-caption tracking-[0.08em] text-muted uppercase">
                  <span
                    aria-hidden="true"
                    className="stat-mark inline-block size-2 shrink-0"
                    style={{ background: `var(--c${(i % 4) + 1})` }}
                  />
                  <span className="min-w-0 break-words">{item.label}</span>
                </dt>
                <dd className="m-0">
                  <span className="mt-1 block text-[22px] leading-[1.3] font-medium break-words text-ink tabular-nums">
                    {item.value}
                  </span>
                  {item.note ? (
                    <span className="block text-[12px] text-muted">{item.note}</span>
                  ) : null}
                </dd>
              </div>
            ))}
          </dl>
        </div>
      ) : (
        <p className="py-2 font-mono text-[12px] text-faint">No figures.</p>
      )}
    </BlockFrame>
  );
};
