import { useRef, useState } from 'react';
import { Download } from 'lucide-react';
import { BlockFrame } from '../BlockFrame';
import { downloadCsv } from '../exportImage';
import { DataTable } from './DataTable';
import { cellText } from './format';
import { InlineText } from './InlineText';
import { useWidth } from './useWidth';

// ```compare — the options side by side in a DataTable, every row equal: the
// block lays out the facts and never marks a winner (the user decides).
// Optional note below.

// Only wide tables (name + 4 criteria or more) or horizontally overflowing ones gain from EXPAND.
const WIDE_COLUMNS = 5;
// Below this block width, three or more criteria read better stacked than scrolled.
const STACK_BELOW = 460;

// One option per row: its name, then each criterion as label / value.
const CompareStack = ({ criteria, rows }) => (
  <ul data-testid="compare-stack" className="m-0 grid list-none divide-y divide-line border-y border-line p-0">
    {rows.map((row, r) => {
      return (
        <li key={r} className="px-1.5 py-2.5">
          <p className="m-0 mb-1.5 text-aside font-medium text-ink">
            <InlineText text={cellText(row[0])} />
          </p>
          <dl className="m-0 grid grid-cols-[minmax(0,9rem)_minmax(0,1fr)] gap-x-3 gap-y-1 text-aside">
            {criteria.map((label, c) => (
              <div key={c} className="contents">
                <dt className="font-mono text-caption tracking-[0.08em] text-muted uppercase leading-[1.7]">
                  {label}
                </dt>
                <dd className="m-0 text-ink-soft">
                  <InlineText text={cellText(row[c + 1])} />
                </dd>
              </div>
            ))}
          </dl>
        </li>
      );
    })}
  </ul>
);

export const CompareBlock = ({ model, source, streaming }) => {
  const [sort, setSort] = useState(null);
  const [overflowing, setOverflowing] = useState(false);
  const ref = useRef(null);
  const width = useWidth(ref);
  const rows = model.rows || [];
  const criteria = model.criteria || [];
  const columns = criteria.length ? ['Option', ...criteria] : [];

  return (
    <BlockFrame
      kind="compare"
      expandable={columns.length >= WIDE_COLUMNS || overflowing}
      title={model.title}
      status={rows.length ? `${rows.length} options` : undefined}
      source={source}
      origin="model"
      streaming={streaming}
      empty={rows.length === 0}
      actions={
        rows.length
          ? [
              {
                id: 'download',
                label: 'Download CSV',
                icon: <Download />,
                onClick: () => downloadCsv(columns, rows, model.title)
              }
            ]
          : []
      }
    >
      <div ref={ref} className="min-w-0" />
      {rows.length && criteria.length >= 3 && width < STACK_BELOW ? (
        <CompareStack criteria={criteria} rows={rows} />
      ) : rows.length ? (
        <DataTable
          columns={columns}
          rows={rows}
          sort={sort}
          onSortChange={setSort}
          onOverflowChange={setOverflowing}
        />
      ) : (
        <p className="py-2 font-mono text-block text-note">No rows.</p>
      )}
      {model.note ? (
        <p className="mt-2.5 mb-0 text-aside text-muted">
          <InlineText text={model.note} />
        </p>
      ) : null}
    </BlockFrame>
  );
};
