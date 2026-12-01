import { BlockFrame } from '../BlockFrame';
import { DataTable } from './DataTable';
import { InlineText } from './InlineText';

// ```compare — a DataTable with the `pick` row tinted (--pick-tint) and a PICK tag
// in the accent colour. Optional note below.

// Only wide tables (name + 4 criteria or more) gain from EXPAND's bigger view.
const WIDE_COLUMNS = 5;

export const CompareBlock = ({ model, source, streaming }) => {
  const rows = model.rows || [];
  const criteria = model.criteria || [];
  const columns = criteria.length ? ['Option', ...criteria] : [];

  return (
    <BlockFrame
      kind="compare"
      expandable={columns.length >= WIDE_COLUMNS}
      title={model.title}
      status={rows.length ? `${rows.length} options` : undefined}
      source={source}
      origin="model"
      streaming={streaming}
      empty={rows.length === 0}
    >
      {rows.length ? (
        <DataTable columns={columns} rows={rows} pickIndex={model.pickIndex ?? -1} />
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
