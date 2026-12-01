import { useMemo, useState } from 'react';
import { cn } from '../../lib/cn';
import { cellText, compareCells, isNumericColumn } from './format';

// Shared sortable table (compare, chart TABLE view). Click a header to sort
// ascending, again for descending, a third time for the original order.
// Numeric columns are right-aligned with tabular numbers.
//
// Props:
//   columns    header labels; if all are empty the header row is not shown
//   rows       arrays of cells (strings or numbers)
//   pickIndex  index into `rows` of the picked row (tinted, PICK tag), or -1

export const DataTable = ({ columns = [], rows = [], pickIndex = -1 }) => {
  const [sort, setSort] = useState(null); // {c, dir: 1 | -1}

  const width = Math.max(columns.length, ...rows.map((r) => r.length), 0);
  const cols = Array.from({ length: width }, (_, i) => columns[i] ?? '');
  const showHead = cols.some((c) => String(c).trim());

  const numeric = useMemo(
    () => Array.from({ length: width }, (_, c) => c > 0 && isNumericColumn(rows, c)),
    [rows, width]
  );

  const order = useMemo(() => {
    const idx = rows.map((_, i) => i);
    if (!sort) return idx;
    return idx.sort((a, b) => {
      const r = compareCells(rows[a][sort.c], rows[b][sort.c]);
      if (r === Infinity || r === -Infinity) return r > 0 ? 1 : -1; // empty cells last
      return sort.dir * r || a - b;
    });
  }, [rows, sort]);

  const toggleSort = (c) =>
    setSort((s) => (!s || s.c !== c ? { c, dir: 1 } : s.dir === 1 ? { c, dir: -1 } : null));

  return (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse text-[13px] tabular-nums">
        {showHead ? (
          <thead>
            <tr>
              {cols.map((label, c) => {
                const active = sort && sort.c === c;
                return (
                  <th
                    key={c}
                    scope="col"
                    aria-sort={active ? (sort.dir === 1 ? 'ascending' : 'descending') : undefined}
                    className={cn(
                      'border-b border-line-strong py-1.5 pr-2.5 font-mono text-caption font-normal whitespace-nowrap text-muted uppercase tracking-[0.08em] first:pl-1.5',
                      numeric[c] ? 'text-right' : 'text-left'
                    )}
                  >
                    <button
                      type="button"
                      onClick={() => toggleSort(c)}
                      className="uppercase tracking-[inherit] transition-colors hover:text-ink"
                    >
                      {String(label)}
                      {active ? (sort.dir === 1 ? ' ↑' : ' ↓') : ''}
                    </button>
                  </th>
                );
              })}
            </tr>
          </thead>
        ) : null}
        <tbody>
          {order.map((r) => {
            const row = rows[r];
            const picked = r === pickIndex;
            return (
              <tr
                key={r}
                data-pick={picked ? 'true' : undefined}
                className={cn(
                  'border-b border-line last:border-b-0',
                  picked && 'bg-pick-tint font-medium'
                )}
              >
                {cols.map((_, c) => (
                  <td
                    key={c}
                    className={cn(
                      'py-[7px] pr-2.5 align-top text-ink-soft first:pl-1.5',
                      numeric[c] && 'text-right',
                      picked && 'text-ink first:whitespace-nowrap'
                    )}
                  >
                    {cellText(row[c])}
                    {picked && c === 0 ? (
                      <span className="ml-2 rounded-[2px] border border-accent px-1 font-mono text-[10.5px] font-normal tracking-[0.1em] text-accent uppercase">
                        Pick
                      </span>
                    ) : null}
                  </td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
};
