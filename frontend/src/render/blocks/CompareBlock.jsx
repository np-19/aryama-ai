import { useState } from 'react';
import { BlockFrame } from '../BlockFrame';
import { downloadCsv } from '../exportImage';
import { DataTable } from './DataTable';
import { InlineText } from './InlineText';

// ```compare — a DataTable with the `pick` row tinted (--pick-tint) and a PICK tag
// in the accent colour. Optional note below.

// Only wide tables (name + 4 criteria or more) or horizontally overflowing ones gain from EXPAND.
const WIDE_COLUMNS = 5;

export const CompareBlock = ({ model, source, streaming }) => {
  const [sort, setSort] = useState(null);
  const [overflowing, setOverflowing] = useState(false);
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
                id: 'csv',
                label: 'CSV',
                onClick: () => downloadCsv(columns, rows, model.title)
              }
            ]
          : []
      }
    >
      {rows.length ? (
        <DataTable
          columns={columns}
          rows={rows}
          pickIndex={model.pickIndex ?? -1}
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
