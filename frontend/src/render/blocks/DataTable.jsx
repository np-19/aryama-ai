import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { getCoreRowModel, getSortedRowModel, useReactTable } from '@tanstack/react-table';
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
  missingLabel,
  sort: controlledSort,
  onSortChange,
  onOverflowChange
}) => {
  const [internalSort, setInternalSort] = useState([]);
  const sorting = controlledSort ?? internalSort;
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

  const descending = sorting[0]?.desc || false;
  const tableColumns = useMemo(() => Array.from({ length: width }, (_, index) => ({
    id: String(index),
    accessorFn: (row) => row[index],
    sortUndefined: false,
    sortingFn: (a, b, id) => {
      const comparison = compareCells(a.getValue(id), b.getValue(id));
      // TanStack reverses the comparison for descending order. Blanks always go last.
      return Number.isFinite(comparison) ? comparison : Math.sign(comparison) * (descending ? -1 : 1);
    }
  })), [width, descending]);
  const table = useReactTable({
    data: rows,
    columns: tableColumns,
    state: { sorting },
    onSortingChange: onSortChange || setInternalSort,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    enableMultiSort: false,
    sortDescFirst: false
  });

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
                const column = table.getColumn(String(c));
                const direction = column.getIsSorted();
                return (
                  <th
                    key={c}
                    scope="col"
                    aria-sort={direction === 'asc' ? 'ascending' : direction === 'desc' ? 'descending' : 'none'}
                    className={cn(
                      'border-b border-line-strong py-1.5 pr-2.5 font-mono text-caption font-normal whitespace-nowrap text-muted uppercase tracking-[0.08em] first:pl-1.5',
                      numeric[c] ? 'text-right' : 'text-left',
                      c === 0 && 'sticky left-0 z-10',
                      c === 0 && stickyFirst && 'bg-(--surface) shadow-[1px_0_0_var(--line)]'
                    )}
                  >
                    <button
                      type="button"
                      onClick={column.getToggleSortingHandler()}
                      className={cn(
                        'group/th inline-flex w-full items-center gap-1 uppercase tracking-[inherit] transition-colors hover:text-ink',
                        numeric[c] && 'justify-end'
                      )}
                    >
                      {String(label)}
                      {direction ? (
                        direction === 'asc' ? ' ↑' : ' ↓'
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
          {table.getRowModel().rows.map(({ id, original: row }) => {
            return (
              <tr
                key={id}
                className="border-b border-line last:border-b-0"
              >
                {cols.map((_, c) => {
                  const text = row[c] === null && missingLabel ? missingLabel : cellText(row[c]);
                  return (
                    <td
                      key={c}
                      className={cn(
                        'py-[7px] pr-2.5 align-top text-ink-soft first:pl-1.5',
                        numeric[c] && 'text-right',
                        // Text columns keep a readable width and the table scrolls,
                        // instead of wrapping one word per line on phones.
                        c > 0 && !numeric[c] && 'min-w-[7.5rem]',
                        c === 0 && 'sticky left-0 z-10',
                        c === 0 &&
                          stickyFirst &&
                          'bg-(--surface) shadow-[1px_0_0_var(--line)]'
                      )}
                    >
                      {typeof row[c] === 'number' ? text : <InlineText text={text} />}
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
