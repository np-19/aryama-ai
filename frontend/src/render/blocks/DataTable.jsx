import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowUpDown } from 'lucide-react';
import { cn } from '../../lib/cn';
import { cellText, compareCells, isNumericColumn } from './format';
import { InlineText } from './InlineText';

// Shared sortable table (compare, chart TABLE view). Click a header to sort
// ascending, again for descending, a third time for the original order.
// Numeric columns are right-aligned with tabular numbers.
//
// Props:
//   columns    header labels; if all are empty the header row is not shown
//   rows       arrays of cells (strings or numbers)
//   pickIndex  index into `rows` of the picked row (tinted, PICK tag), or -1

function scrollMask({ left, right }) {
  if (!left && !right) return undefined;
  const stops = [
    left ? 'transparent 0, #000 20px' : '#000 0',
    right ? '#000 calc(100% - 24px), transparent 100%' : '#000 100%'
  ].join(', ');
  const value = `linear-gradient(to right, ${stops})`;
  return { maskImage: value, WebkitMaskImage: value };
}

export const DataTable = ({
  columns = [],
  rows = [],
  pickIndex = -1,
  sort: controlledSort,
  onSortChange,
  onOverflowChange
}) => {
  const [internalSort, setInternalSort] = useState(null); // {c, dir: 1 | -1}
  const sort = onSortChange ? controlledSort ?? null : internalSort;
  const setSort = onSortChange || setInternalSort;
  const scrollRef = useRef(null);
  const [fade, setFade] = useState({ left: false, right: false });

  const updateFade = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const overflow = el.scrollWidth > el.clientWidth + 2;
    const left = overflow && el.scrollLeft > 2;
    const right = overflow && el.scrollLeft + el.clientWidth < el.scrollWidth - 2;
    onOverflowChange?.(overflow);
    setFade((prev) => (prev.left === left && prev.right === right ? prev : { left, right }));
  }, [onOverflowChange]);

  useLayoutEffect(() => {
    updateFade();
    const el = scrollRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(updateFade);
    ro.observe(el);
    return () => ro.disconnect();
  }, [updateFade, rows.length, columns.length]);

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

  const stickyFirst = fade.left;

  return (
    <div
      ref={scrollRef}
      onScroll={updateFade}
      style={scrollMask(fade)}
      className="overflow-x-auto"
    >
      <table className="w-full border-collapse text-aside tabular-nums">
        {showHead ? (
          <thead>
            <tr>
              {cols.map((label, c) => {
                const active = sort && sort.c === c;
                return (
                  <th
                    key={c}
                    scope="col"
                    aria-sort={active ? (sort.dir === 1 ? 'ascending' : 'descending') : 'none'}
                    className={cn(
                      'border-b border-line-strong py-1.5 pr-2.5 font-mono text-caption font-normal whitespace-nowrap text-muted uppercase tracking-[0.08em] first:pl-1.5',
                      numeric[c] ? 'text-right' : 'text-left',
                      c === 0 && 'sticky left-0 z-10',
                      c === 0 && stickyFirst && 'bg-canvas shadow-[1px_0_0_var(--line)]'
                    )}
                  >
                    <button
                      type="button"
                      onClick={() => toggleSort(c)}
                      className={cn(
                        'group/th inline-flex w-full items-center gap-1 uppercase tracking-[inherit] transition-colors hover:text-ink',
                        numeric[c] && 'justify-end'
                      )}
                    >
                      {String(label)}
                      {active ? (
                        sort.dir === 1 ? ' ↑' : ' ↓'
                      ) : (
                        <ArrowUpDown
                          aria-hidden="true"
                          className="size-2.5 shrink-0 opacity-0 transition-opacity group-hover/th:opacity-60"
                        />
                      )}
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
                {cols.map((_, c) => {
                  const text = cellText(row[c]);
                  return (
                    <td
                      key={c}
                      className={cn(
                        'py-[7px] pr-2.5 align-top text-ink-soft first:pl-1.5',
                        numeric[c] && 'text-right',
                        picked && 'text-ink first:whitespace-nowrap',
                        c === 0 && 'sticky left-0 z-10',
                        c === 0 &&
                          stickyFirst &&
                          (picked ? 'bg-panel shadow-[1px_0_0_var(--line)]' : 'bg-canvas shadow-[1px_0_0_var(--line)]')
                      )}
                    >
                      {typeof row[c] === 'number' ? text : <InlineText text={text} />}
                      {picked && c === 0 ? (
                        <span className="ml-2 rounded-[2px] border border-pick px-1 font-mono text-tiny font-normal tracking-[0.1em] text-pick uppercase">
                          Pick
                        </span>
                      ) : null}
                    </td>
                  );
                })}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
};
