import { BlockFrame } from '../BlockFrame';
import { cn } from '../../lib/cn';
import { InlineText } from './InlineText';

// ```stats — up to 4 columns (2 when the column is narrow), a mono label,
// a large tabular value and a muted note.

const COLS = { 1: '@[520px]:grid-cols-1', 2: '@[520px]:grid-cols-2', 3: '@[520px]:grid-cols-3' };
const MAX_W = { 1: 'max-w-[240px]', 2: 'max-w-[440px]', 3: 'max-w-[640px]' };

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
              COLS[items.length] || '@[520px]:grid-cols-4',
              MAX_W[items.length]
            )}
          >
            {items.map((item, i) => (
              <div key={i} data-stat="" className="min-w-0 py-2.5 pr-3">
                <dt className="font-mono text-caption tracking-[0.08em] text-muted uppercase break-words">
                  {item.label}
                </dt>
                <dd className="m-0">
                  <span className="mt-1 block text-figure leading-[1.3] font-medium break-words text-ink tabular-nums">
                    {item.value}
                  </span>
                  {item.note ? (
                    <span className="block text-block text-muted">
                      <InlineText text={item.note} />
                    </span>
                  ) : null}
                </dd>
              </div>
            ))}
          </dl>
        </div>
      ) : (
        <p className="py-2 font-mono text-block text-note">No figures.</p>
      )}
    </BlockFrame>
  );
};
