import { BlockFrame } from '../BlockFrame';

// TEMPORARY (Task 3): shows any parsed block as a plain table so the frame and the
// message integration can be tested before the real blocks exist. Task 4 replaces
// it with chart / compare / stats / timeline renderers.

const str = (v) => (v === null || v === undefined ? '' : String(v));

function tableFor(model) {
  switch (model?.kind) {
    case 'chart':
      return { head: model.columns || [], rows: model.rows || [] };
    case 'compare':
      return { head: ['', ...(model.criteria || [])], rows: model.rows || [] };
    case 'stats':
      return {
        head: ['Label', 'Value', 'Note'],
        rows: (model.items || []).map((i) => [i.label, i.value, i.note])
      };
    case 'timeline':
      return {
        head: ['When', 'What', 'Status'],
        rows: (model.groups || []).flatMap((g) =>
          (g.items || []).map((i) => [g.when, i.what, i.status])
        )
      };
    case 'choices':
      return {
        head: ['Option', 'Description'],
        rows: (model.options || []).map((o) => [o.label, o.description])
      };
    case 'form':
      return {
        head: ['Field', 'Type', 'Required'],
        rows: (model.fields || []).map((f) => [f.label, f.type, f.required ? 'yes' : ''])
      };
    default:
      return { head: [], rows: [] };
  }
}

export const PlainTableBlock = ({ model, source, streaming }) => {
  const { head, rows } = tableFor(model);
  const title = model.title || model.question || '';
  const hasHead = head.some((h) => str(h));

  return (
    <BlockFrame
      kind={model.kind}
      title={title}
      source={source}
      origin="model"
      streaming={streaming}
      empty={rows.length === 0}
    >
      {rows.length > 0 ? (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-small">
            {hasHead ? (
              <thead>
                <tr>
                  {head.map((h, i) => (
                    <th
                      key={i}
                      className="border-b border-line-strong px-2 py-1.5 text-left font-mono text-caption font-medium uppercase tracking-[0.08em] text-muted first:pl-0"
                    >
                      {str(h)}
                    </th>
                  ))}
                </tr>
              </thead>
            ) : null}
            <tbody>
              {rows.map((row, r) => (
                <tr key={r} className="border-b border-line last:border-b-0">
                  {row.map((cell, c) => (
                    <td key={c} className="px-2 py-1.5 align-top text-ink-soft first:pl-0">
                      {str(cell)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="py-2 font-mono text-[12px] text-faint">No rows.</p>
      )}
    </BlockFrame>
  );
};
