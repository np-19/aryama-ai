import { BlockFrame } from '../BlockFrame';
import { DataTable } from './DataTable';

// ```compare — a DataTable with the `pick` row tinted (--pick-tint) and a PICK tag
// in the accent colour. Optional note below.

export const CompareBlock = ({ model, source, streaming }) => {
  const rows = model.rows || [];
  const criteria = model.criteria || [];
  const columns = criteria.length ? ['Option', ...criteria] : [];

  return (
    <BlockFrame
      kind="compare"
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
        <p className="py-2 font-mono text-[12px] text-faint">No rows.</p>
      )}
      {model.note ? <p className="mt-2.5 mb-0 text-[13px] text-muted">{model.note}</p> : null}
    </BlockFrame>
  );
};
