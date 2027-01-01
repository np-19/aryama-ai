import {
  Children,
  isValidElement,
  useMemo,
  useState,
  type CSSProperties,
  type ReactElement,
  type ReactNode
} from 'react';
import {
  columnFilteringFeature,
  createFilteredRowModel,
  createSortedRowModel,
  flexRender,
  globalFilteringFeature,
  rowSortingFeature,
  tableFeatures,
  useTable,
  type ColumnDef,
  type SortingState
} from '@tanstack/react-table';
import { ArrowDown, ArrowUp, ArrowUpDown, Check, Copy, Download, Search, X } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '../../ui/Button';
import { Input } from '../../ui/Field';
import { PlainButton } from '../../ui/ListRow';
import { cn } from '../../../lib/cn';
import { extractPlainText } from './utils';

const FILTER_ROW_THRESHOLD = 6;

type Align = 'left' | 'center' | 'right';
type CopyMode = 'csv' | 'md';

interface TableCellValue {
  content: ReactNode;
  text: string;
  num: number | null;
}

interface TableRowRecord {
  _rowIndex: number;
  _colIds: string[];
  [colId: string]: TableCellValue | number | string[];
}

interface ParsedColumn {
  id: string;
  headerContent: ReactNode;
  headerText: string;
  align: Align;
  isNumeric: boolean;
}

interface ColumnMeta {
  align?: Align;
  isNumeric?: boolean;
  headerText?: string;
}

type CellElementProps = {
  children?: ReactNode;
  style?: CSSProperties;
  align?: string;
};

function parseNumeric(text: string): number | null {
  const cleaned = String(text ?? '')
    .trim()
    .replace(/^[$€£¥₹+]/, '')
    .replace(/%$/, '')
    .replace(/,/g, '');
  if (!cleaned || !/^-?\d+(\.\d+)?$/.test(cleaned)) return null;
  const num = Number(cleaned);
  return Number.isFinite(num) ? num : null;
}

function getAlign(el: ReactElement<CellElementProps>): Align {
  const align = el?.props?.style?.textAlign || el?.props?.align;
  if (align === 'center' || align === 'right') return align;
  return 'left';
}

function collectByTag(children: ReactNode, tag: string): ReactElement<CellElementProps>[] {
  const result: ReactElement<CellElementProps>[] = [];
  Children.forEach(children, (child) => {
    if (!isValidElement(child)) return;
    const el = child as ReactElement<CellElementProps>;
    if (el.type === tag) {
      result.push(el);
    } else if (el.props?.children) {
      result.push(...collectByTag(el.props.children, tag));
    }
  });
  return result;
}

function parseTableChildren(children: ReactNode): { columns: ParsedColumn[]; rows: TableRowRecord[] } | null {
  const theadEls: ReactElement<CellElementProps>[] = [];
  const tbodyEls: ReactElement<CellElementProps>[] = [];
  const looseRows: ReactElement<CellElementProps>[] = [];

  Children.forEach(children, (child) => {
    if (!isValidElement(child)) return;
    const el = child as ReactElement<CellElementProps>;
    if (el.type === 'thead') theadEls.push(el);
    else if (el.type === 'tbody') tbodyEls.push(el);
    else if (el.type === 'tr') looseRows.push(el);
  });

  const headerRows = theadEls.length > 0 ? collectByTag(theadEls, 'tr') : looseRows.slice(0, 1);
  const bodyRows = tbodyEls.length > 0 ? collectByTag(tbodyEls, 'tr') : looseRows.slice(1);

  if (headerRows.length === 0) return null;

  const headerCells: ReactElement<CellElementProps>[] = [];
  Children.forEach(headerRows[0].props?.children, (cell) => {
    if (isValidElement(cell) && (cell.type === 'th' || cell.type === 'td')) {
      headerCells.push(cell as ReactElement<CellElementProps>);
    }
  });

  if (headerCells.length === 0) return null;

  const colDefs = headerCells.map((cell, index) => ({
    id: `col_${index}`,
    headerContent: cell.props?.children,
    headerText: extractPlainText(cell.props?.children).trim(),
    align: getAlign(cell)
  }));

  const rows: TableRowRecord[] = bodyRows.map((tr, rowIndex) => {
    const cells: ReactElement<CellElementProps>[] = [];
    Children.forEach(tr.props?.children, (cell) => {
      if (isValidElement(cell) && (cell.type === 'td' || cell.type === 'th')) {
        cells.push(cell as ReactElement<CellElementProps>);
      }
    });

    const record: TableRowRecord = { _rowIndex: rowIndex, _colIds: colDefs.map((c) => c.id) };
    colDefs.forEach((col, colIndex) => {
      const cell = cells[colIndex];
      const content = cell ? cell.props?.children : null;
      const text = extractPlainText(content).trim();
      record[col.id] = {
        content,
        text,
        num: parseNumeric(text)
      };
    });
    return record;
  });

  // Mark columns where every non-empty cell is numeric so we can apply tabular-nums.
  const enrichedCols: ParsedColumn[] = colDefs.map((col) => {
    const nonEmpty = rows
      .map((r) => r[col.id] as TableCellValue | undefined)
      .filter((c): c is TableCellValue => Boolean(c && c.text !== ''));
    const isNumeric = nonEmpty.length > 0 && nonEmpty.every((c) => c.num !== null);
    return { ...col, isNumeric };
  });

  return { columns: enrichedCols, rows };
}

function escapeCsvCell(value: unknown): string {
  const str = String(value ?? '');
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function toCsv(columns: ParsedColumn[], rows: Array<{ original: TableRowRecord }>): string {
  const header = columns.map((c) => escapeCsvCell(c.headerText)).join(',');
  const lines = rows.map((row) =>
    columns
      .map((c) => {
        const cell = row.original[c.id] as TableCellValue | undefined;
        return escapeCsvCell(cell?.text ?? '');
      })
      .join(',')
  );
  return [header, ...lines].join('\n');
}

function toMarkdown(columns: ParsedColumn[], rows: Array<{ original: TableRowRecord }>): string {
  const escapePipe = (s: unknown) => String(s ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
  const header = `| ${columns.map((c) => escapePipe(c.headerText)).join(' | ')} |`;
  const divider = `| ${columns
    .map((c) => (c.align === 'center' ? ':---:' : c.align === 'right' ? '---:' : '---'))
    .join(' | ')} |`;
  const body = rows.map(
    (row) =>
      `| ${columns
        .map((c) => {
          const cell = row.original[c.id] as TableCellValue | undefined;
          return escapePipe(cell?.text ?? '');
        })
        .join(' | ')} |`
  );
  return [header, divider, ...body].join('\n');
}

function smartSort(
  rowA: { original: TableRowRecord },
  rowB: { original: TableRowRecord },
  columnId: string
): number {
  const a = rowA.original[columnId] as TableCellValue | undefined;
  const b = rowB.original[columnId] as TableCellValue | undefined;
  if (!a && !b) return 0;
  if (!a || a.text === '') return 1;
  if (!b || b.text === '') return -1;
  if (a.num !== null && b.num !== null) {
    return a.num - b.num;
  }
  return a.text.localeCompare(b.text, undefined, { numeric: true, sensitivity: 'base' });
}

function smartGlobalFilter(
  row: { original: TableRowRecord },
  _columnId: string,
  filterValue: unknown
): boolean {
  const needle = String(filterValue ?? '').trim().toLowerCase();
  if (!needle) return true;
  const cols = row.original._colIds || [];
  return cols.some((id: string) => {
    const cell = row.original[id] as TableCellValue | undefined;
    return (cell?.text ?? '').toLowerCase().includes(needle);
  });
}

const TABLE_FEATURES = tableFeatures({
  columnFilteringFeature,
  globalFilteringFeature,
  rowSortingFeature,
  filteredRowModel: createFilteredRowModel(),
  sortedRowModel: createSortedRowModel(),
  sortFns: { smartSort },
  filterFns: { smartGlobalFilter }
});

const EMPTY_ROWS: TableRowRecord[] = [];
const EMPTY_COLS: ColumnDef<typeof TABLE_FEATURES, TableRowRecord>[] = [];
const EMPTY_SORTING: SortingState = [];

const ALIGN_CLASS: Record<Align, string> = {
  left: 'text-left',
  center: 'text-center',
  right: 'text-right'
};

export interface DataTableProps {
  children?: ReactNode;
  streaming?: boolean;
}

export function DataTable({ children, streaming = false }: DataTableProps) {
  const parsed = useMemo(() => parseTableChildren(children), [children]);
  const [sorting, setSorting] = useState<SortingState>([]);
  const [globalFilter, setGlobalFilter] = useState('');
  const [copiedMode, setCopiedMode] = useState<CopyMode | null>(null);

  const columns = useMemo<ColumnDef<typeof TABLE_FEATURES, TableRowRecord>[]>(() => {
    if (!parsed) return EMPTY_COLS;
    return parsed.columns.map((col) => ({
      id: col.id,
      accessorFn: (row) => (row[col.id] as TableCellValue | undefined)?.text ?? '',
      header: () => col.headerContent,
      cell: ({ row }) => (row.original[col.id] as TableCellValue | undefined)?.content ?? null,
      sortFn: 'smartSort',
      meta: {
        align: col.align,
        isNumeric: col.isNumeric,
        headerText: col.headerText
      } satisfies ColumnMeta
    }));
  }, [parsed]);

  const data = useMemo(() => parsed?.rows ?? EMPTY_ROWS, [parsed]);

  const table = useTable({
    features: TABLE_FEATURES,
    data,
    columns,
    state: {
      sorting: streaming ? EMPTY_SORTING : sorting,
      globalFilter: streaming ? '' : globalFilter
    },
    onSortingChange: setSorting,
    onGlobalFilterChange: setGlobalFilter,
    globalFilterFn: 'smartGlobalFilter',
    enableSorting: !streaming
  });

  if (!parsed) {
    return (
      <div className="chat-block">
        <div className="overflow-x-auto">
          <table className="chat-table">{children}</table>
        </div>
      </div>
    );
  }

  const visibleRows = table.getRowModel().rows;
  const totalRows = parsed.rows.length;
  const showSearch = !streaming && totalRows >= FILTER_ROW_THRESHOLD;

  const copyAs = async (mode: CopyMode) => {
    try {
      const text = mode === 'csv'
        ? toCsv(parsed.columns, visibleRows)
        : toMarkdown(parsed.columns, visibleRows);
      await navigator.clipboard.writeText(text);
      setCopiedMode(mode);
      window.setTimeout(() => setCopiedMode((curr) => (curr === mode ? null : curr)), 1600);
    } catch {
      toast.error('Could not copy table.');
    }
  };

  return (
    <div className="chat-block" data-testid="chat-data-table">
      <div className="chat-block-bar study-block-toolbar">
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="shrink-0 font-mono text-caption tabular-nums text-muted">
            {globalFilter
              ? `${visibleRows.length} of ${totalRows} rows`
              : `${totalRows} ${totalRows === 1 ? 'row' : 'rows'}`}
          </span>

          {showSearch && (
            <div className="relative flex min-w-0 max-w-[190px] items-center">
              <Search
                aria-hidden="true"
                className="pointer-events-none absolute left-2 size-3 text-faint"
              />
              <Input
                type="search"
                size="sm"
                value={globalFilter}
                onChange={(e) => setGlobalFilter(e.target.value)}
                placeholder="Filter rows…"
                aria-label="Filter table rows"
                className="h-6 rounded-md border border-line bg-panel pl-6.5 pr-6 text-caption text-ink placeholder:text-faint focus:border-line-strong"
              />
              {globalFilter && (
                <PlainButton
                  onClick={() => setGlobalFilter('')}
                  aria-label="Clear table filter"
                  className="absolute right-1.5 inline-flex size-4 items-center justify-center rounded text-faint hover:text-ink"
                >
                  <X className="size-3" />
                </PlainButton>
              )}
            </div>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1" role="group" aria-label="Export table">
          <Button
            variant="code"
            size="mini"
            onClick={() => copyAs('csv')}
            className="rounded-lg"
            title="Copy table as CSV"
          >
            {copiedMode === 'csv' ? <Check /> : <Download />}
            {copiedMode === 'csv' ? 'Copied' : 'CSV'}
          </Button>
          <Button
            variant="code"
            size="mini"
            onClick={() => copyAs('md')}
            className="-mr-1 rounded-lg"
            title="Copy table as Markdown"
          >
            {copiedMode === 'md' ? <Check /> : <Copy />}
            {copiedMode === 'md' ? 'Copied' : 'Copy'}
          </Button>
        </div>
      </div>

      <div className="overflow-x-auto">
        <table className="chat-table">
          <thead>
            {table.getHeaderGroups().map((headerGroup) => (
              <tr key={headerGroup.id}>
                {headerGroup.headers.map((header) => {
                  const meta = (header.column.columnDef.meta || {}) as ColumnMeta;
                  const sorted = header.column.getIsSorted();
                  const canSort = header.column.getCanSort() && totalRows > 1;
                  const alignClass = (meta.align && ALIGN_CLASS[meta.align]) || 'text-left';

                  return (
                    <th
                      key={header.id}
                      scope="col"
                      aria-sort={
                        sorted === 'asc'
                          ? 'ascending'
                          : sorted === 'desc'
                            ? 'descending'
                            : canSort
                              ? 'none'
                              : undefined
                      }
                      className={cn(alignClass)}
                    >
                      {canSort ? (
                        <PlainButton
                          onClick={header.column.getToggleSortingHandler()}
                          className={cn(
                            'group/sort inline-flex max-w-full items-center gap-1.5 rounded text-inherit transition-colors hover:text-ink',
                            meta.align === 'right' && 'flex-row-reverse',
                            meta.align === 'center' && 'justify-center'
                          )}
                        >
                          <span className="truncate">
                            {flexRender(header.column.columnDef.header, header.getContext())}
                          </span>
                          {sorted === 'asc' ? (
                            <ArrowUp aria-hidden="true" className="size-3 shrink-0 text-accent" />
                          ) : sorted === 'desc' ? (
                            <ArrowDown aria-hidden="true" className="size-3 shrink-0 text-accent" />
                          ) : (
                            <ArrowUpDown
                              aria-hidden="true"
                              className="size-3 shrink-0 text-faint opacity-0 transition-opacity group-hover/sort:opacity-100 group-focus-visible/sort:opacity-100"
                            />
                          )}
                        </PlainButton>
                      ) : (
                        flexRender(header.column.columnDef.header, header.getContext())
                      )}
                    </th>
                  );
                })}
              </tr>
            ))}
          </thead>

          <tbody>
            {visibleRows.length > 0 ? (
              visibleRows.map((row) => (
                <tr key={row.id}>
                  {row.getAllCells().map((cell) => {
                    const meta = (cell.column.columnDef.meta || {}) as ColumnMeta;
                    return (
                      <td
                        key={cell.id}
                        className={cn(
                          (meta.align && ALIGN_CLASS[meta.align]) || 'text-left',
                          meta.isNumeric && 'font-mono tabular-nums'
                        )}
                      >
                        {flexRender(cell.column.columnDef.cell, cell.getContext())}
                      </td>
                    );
                  })}
                </tr>
              ))
            ) : (
              <tr>
                <td
                  colSpan={parsed.columns.length}
                  className="py-5 text-center text-small text-muted"
                >
                  No matching rows.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
