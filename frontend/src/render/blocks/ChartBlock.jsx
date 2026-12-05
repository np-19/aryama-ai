import { lazy, Suspense, useRef, useState } from 'react';
import { Download } from 'lucide-react';
import { toast } from 'sonner';
import { BlockFrame } from '../BlockFrame';
import { downloadCsv, downloadPng, downloadSvg } from '../exportImage';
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

function readSvgExport(svgEl) {
  if (!svgEl) return null;
  const vb = (svgEl.getAttribute('viewBox') || '').trim().split(/[\s,]+/).map(Number);
  const width = vb.length === 4 && vb[2] > 0 ? vb[2] : Number(svgEl.getAttribute('width')) || 640;
  const height = vb.length === 4 && vb[3] > 0 ? vb[3] : Number(svgEl.getAttribute('height')) || 216;
  return { markup: svgEl.outerHTML, size: { width, height } };
}

export const ChartBlock = ({ model, source, streaming }) => {
  const [view, setView] = useState('chart');
  const [tableSort, setTableSort] = useState([]);
  const svgRef = useRef(null);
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
  const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
  const status = pie
    ? plural(sliceCount, 'slice')
    : model.type === 'scatter' || model.type === 'bubble'
      ? plural(pointCount, 'point')
      : model.type === 'waterfall'
        ? plural(rows.length, 'step')
        : model.type === 'funnel'
          ? plural(rows.length, 'stage')
          : `${plural(pointCount, 'point')} · ${series} series`;

  const actions = rows.length
    ? [
        {
          id: 'csv',
          label: 'Download CSV',
          icon: <Download />,
          onClick: () => downloadCsv(columns, rows, model.title)
        },
        ...(!isTable
          ? [
              {
                id: 'svg',
                label: 'Download SVG',
                icon: <Download />,
                onClick: () => {
                  const exp = readSvgExport(svgRef.current);
                  if (exp) downloadSvg(exp.markup, exp.size, model.title || 'chart');
                }
              },
              {
                id: 'png',
                label: 'Download PNG',
                icon: <Download />,
                onClick: () => {
                  const exp = readSvgExport(svgRef.current);
                  if (exp) {
                    downloadPng(exp.markup, exp.size, model.title || 'chart').catch(() =>
                      toast.error('Could not export PNG.')
                    );
                  }
                }
              }
            ]
          : [])
      ]
    : [];

  return (
    <BlockFrame
      kind="chart"
      expandable
      preserveOnExpand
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
      actions={actions}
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
        <ChartView model={model} svgRef={svgRef} />
      )}
    </BlockFrame>
  );
};
