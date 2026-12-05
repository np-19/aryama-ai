import { lazy, Suspense, useState } from 'react';
import { BlockFrame } from '../BlockFrame';
import { DataTable } from './DataTable';
import { isPieType, pieSlices } from './chartScale';

const ChartPlot = lazy(() => import('./ChartView'));

export function ChartView(props) {
  return (
    <Suspense fallback={<p role="status" className="min-h-[176px] text-small text-muted">Loading chart…</p>}>
      <ChartPlot {...props} />
    </Suspense>
  );
}

function ChartCanvas({ model, title }) {
  const dense = !isPieType(model.type) && (model.rows?.length || 0) > 10;
  const minWidth = dense ? Math.min(1800, 60 + model.rows.length * 30) : undefined;
  return (
    <div
      className={dense ? 'max-h-[420px] overflow-auto focus-visible:outline-1 focus-visible:outline-accent' : undefined}
      role={dense ? 'region' : undefined}
      aria-label={dense ? title || 'Chart preview' : undefined}
      tabIndex={dense ? 0 : undefined}
    >
      <div style={{ minWidth }}><ChartView model={model} /></div>
    </div>
  );
}

export const ChartBlock = ({ model, source, streaming }) => {
  const [view, setView] = useState('chart');
  const [tableSort, setTableSort] = useState([]);
  const rows = model.rows || [];
  const columns = model.columns || [];
  const series = Math.max(0, columns.length - 1);
  const pie = isPieType(model.type);
  const sliceCount = pie ? pieSlices(rows).length : 0;
  const pointCount = rows.filter((row) => row.slice(1).some((value) => typeof value === 'number')).length;
  const missingCount = rows.reduce((count, row) => count + row.slice(1).filter((value) => value === null).length, 0);
  const canPlot = pie ? sliceCount > 0 : pointCount > 0;
  const isTable = view === 'table' || !canPlot;
  const warnings = [...new Set(model.warnings)];
  const pieExcludesData = pie && (series > 1 || rows.some(([, value]) => typeof value === 'number' && value <= 0));
  const status = pie
    ? `${sliceCount} ${sliceCount === 1 ? 'slice' : 'slices'}`
    : `${pointCount} ${pointCount === 1 ? 'point' : 'points'} · ${series} series`;

  return (
    <BlockFrame
      kind="chart"
      title={model.title}
      status={rows.length ? status : undefined}
      source={source}
      origin="model"
      streaming={streaming}
      empty={rows.length === 0}
      segmented={
        canPlot
          ? {
              value: view,
              onChange: setView,
              ariaLabel: 'Chart view',
              options: [
                { value: 'chart', label: 'Chart' },
                { value: 'table', label: 'Table' }
              ]
            }
          : undefined
      }
    >
      {!streaming && missingCount > 0 ? (
        <p className="mb-2 text-xs text-warning">
          {missingCount} missing {missingCount === 1 ? 'value' : 'values'}. Missing cells are blank in the CSV.
        </p>
      ) : null}
      {!streaming && pieExcludesData ? (
        <p className="mb-2 text-xs text-warning">
          Pie and donut charts show positive values from the first series. All data rows are in the table and CSV.
        </p>
      ) : null}
      {!streaming && warnings.length > 0 ? (
        <details className="mb-2 text-xs text-warning">
          <summary className="cursor-pointer">Chart data warnings ({warnings.length})</summary>
          <ul className="mt-1 list-disc pl-5 break-words">
            {warnings.map((warning) => <li key={warning}>{warning}</li>)}
          </ul>
        </details>
      ) : null}
      {!rows.length ? (
        <p className="py-2 font-mono text-block text-note">No data rows.</p>
      ) : isTable ? (
        <>
          {!canPlot && !streaming ? <p className="mb-2 text-xs text-muted">No values to plot.</p> : null}
          <DataTable columns={columns} rows={rows} missingLabel="Missing" sort={tableSort} onSortChange={setTableSort} />
        </>
      ) : (
        <ChartCanvas model={model} title={model.title} />
      )}
    </BlockFrame>
  );
};
