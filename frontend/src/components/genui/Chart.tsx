import { useEffect, useRef, useState } from 'react';
import type { EChartsType } from 'echarts/core';
import { ChartNoAxesCombined, Download, Expand, Table2, X } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '../ui/Button';
import { IconButton } from '../ui/IconButton';
import { Modal } from '../ui/Modal';
import { GenUITable } from './primitives';
import {
  type ChartProps,
  type EChartsOptionViewProps,
  readChartTheme,
  buildOptions,
  enhanceEChartsOption
} from './chartOptions';

export {
  type ChartKind,
  type ChartProps,
  type EChartsOptionViewProps,
  formatCompactNumber,
  enhanceEChartsOption
} from './chartOptions';

function downloadCsv(labels: Array<string | number>, seriesNames: string[], values: number[][]): void {
  const esc = (v: unknown): string => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const header = ['Label', ...seriesNames].map(esc).join(',');
  const rows = labels.map((label, j) => [label, ...values.map((row) => row[j])].map(esc).join(','));
  const blob = new Blob([[header, ...rows].join('\n')], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = 'chart-data.csv';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

async function exportChartPng(chart: EChartsType | undefined): Promise<void> {
  if (!chart) return;
  try {
    const { stageBg } = readChartTheme(chart.getDom());
    const dataUrl = chart.getDataURL({
      type: 'svg',
      backgroundColor: stageBg
    });
    const width = Math.max(chart.getWidth() || 680, 320);
    const height = Math.max(chart.getHeight() || 360, 200);
    const img = new Image();
    img.src = dataUrl;
    await img.decode();
    const scale = 2;
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(width * scale);
    canvas.height = Math.ceil(height * scale);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('2D context unavailable');
    ctx.fillStyle = stageBg || '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
    if (!blob) throw new Error('Could not encode PNG');
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'chart.png';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  } catch {
    toast.error('Could not export chart as PNG.');
  }
}

export default function Chart(props: ChartProps) {
  const { kind, labels = [], seriesNames = [], values = [], unit } = props;
  const ref = useRef<HTMLDivElement>(null);
  const modalRef = useRef<HTMLDivElement>(null);
  const chartInstanceRef = useRef<EChartsType | undefined>(undefined);
  const modalChartInstanceRef = useRef<EChartsType | undefined>(undefined);
  const [table, setTable] = useState(false);
  const [failed, setFailed] = useState(false);
  const [expanded, setExpanded] = useState(false);

  const valid =
    Array.isArray(labels) &&
    labels.length > 0 &&
    Array.isArray(seriesNames) &&
    seriesNames.length > 0 &&
    Array.isArray(values) &&
    values.length === seriesNames.length &&
    values.every((row) => Array.isArray(row) && row.length === labels.length);

  useEffect(() => {
    if (!valid || table || failed) return;
    const node = ref.current;
    if (!node) return;
    let chart: EChartsType | undefined;
    let disposed = false;
    const paint = () => chart?.setOption(buildOptions(props, node), true);
    const theme = new MutationObserver(paint);
    const observer = new ResizeObserver(() => chart?.resize());
    import('./echarts')
      .then(({ init }) => {
        if (disposed) return;
        chart = init(node, null, { renderer: 'svg' });
        chartInstanceRef.current = chart;
        paint();
        observer.observe(node);
        theme.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-accent'] });
      })
      .catch(() => {
        if (!disposed) setFailed(true);
      });
    return () => {
      disposed = true;
      chartInstanceRef.current = undefined;
      theme.disconnect();
      observer.disconnect();
      chart?.dispose();
    };
  }, [valid, kind, labels, seriesNames, values, unit, table, failed, props]);

  useEffect(() => {
    if (!expanded || !valid) return;
    const node = modalRef.current;
    if (!node) return;
    let chart: EChartsType | undefined;
    let disposed = false;
    const paint = () => chart?.setOption(buildOptions(props, node), true);
    const observer = new ResizeObserver(() => chart?.resize());
    import('./echarts')
      .then(({ init }) => {
        if (disposed) return;
        chart = init(node, null, { renderer: 'svg' });
        modalChartInstanceRef.current = chart;
        paint();
        observer.observe(node);
      })
      .catch(() => undefined);
    return () => {
      disposed = true;
      modalChartInstanceRef.current = undefined;
      observer.disconnect();
      chart?.dispose();
    };
  }, [expanded, valid, props]);

  if (!valid) {
    return <div className="text-small text-muted">Chart data is incomplete or misaligned.</div>;
  }

  const showTable = table || failed;
  return (
    <div className="min-w-0">
      <div className="mb-2 flex items-center justify-between gap-2">
        <span className="text-[12px] text-muted">{unit ? `Unit: ${unit}` : ''}</span>
        <div className="genui-actions">
          <Button size="xs" variant="ghost" onClick={() => downloadCsv(labels, seriesNames, values)}>
            <Download className="size-3.5" />
            CSV
          </Button>
          {failed ? (
            <span className="text-caption text-muted">Showing chart data</span>
          ) : (
            <>
              <Button size="xs" variant="ghost" onClick={() => setTable((v) => !v)}>
                {table ? (
                  <>
                    <ChartNoAxesCombined className="size-3.5" />
                    Chart
                  </>
                ) : (
                  <>
                    <Table2 className="size-3.5" />
                    Data
                  </>
                )}
              </Button>
              {!table && (
                <IconButton size="sm" label="Expand chart" onClick={() => setExpanded(true)}>
                  <Expand className="size-3.5" />
                </IconButton>
              )}
            </>
          )}
        </div>
      </div>

      {showTable ? (
        <GenUITable
          key="data"
          maxHeightClass="max-h-80"
          firstColumnHeader
          headers={['Label', ...seriesNames]}
          rows={labels.map((label, j) => [
            label,
            ...values.map((row) => `${row[j]}${unit ? ` ${unit}` : ''}`)
          ])}
        />
      ) : (
        <div key="plot" ref={ref} role="img" aria-label={seriesNames.join(', ')} className="genui-plot" />
      )}

      <Modal
        open={expanded}
        onClose={() => setExpanded(false)}
        align="fullscreen"
        ariaLabel={seriesNames.join(', ') || 'Expanded chart'}
        className="flex flex-col"
      >
        <div className="flex items-center justify-between gap-2 border-b border-line px-4 py-3">
          <span className="truncate font-semibold text-ink">{seriesNames.join(' · ') || 'Chart'}</span>
          <div className="flex items-center gap-1">
            <IconButton
              label="Download PNG"
              onClick={() => void exportChartPng(modalChartInstanceRef.current ?? chartInstanceRef.current)}
            >
              <Download />
            </IconButton>
            <IconButton label="Close" onClick={() => setExpanded(false)}>
              <X />
            </IconButton>
          </div>
        </div>
        <div className="min-h-0 flex-1 bg-panel p-6">
          <div ref={modalRef} className="h-full min-h-[460px] w-full" />
        </div>
      </Modal>
    </div>
  );
}

export function EChartsOptionView({ option, height = 340 }: EChartsOptionViewProps) {
  const ref = useRef<HTMLDivElement>(null);
  const modalRef = useRef<HTMLDivElement>(null);
  const chartInstanceRef = useRef<EChartsType | undefined>(undefined);
  const modalChartInstanceRef = useRef<EChartsType | undefined>(undefined);
  const [failed, setFailed] = useState(false);
  const [expanded, setExpanded] = useState(false);

  useEffect(() => {
    if (!option || typeof option !== 'object' || failed) return;
    const node = ref.current;
    if (!node) return;
    let chart: EChartsType | undefined;
    let disposed = false;

    const paint = () => {
      if (!chart) return;
      chart.setOption(enhanceEChartsOption(option, node), true);
    };

    const theme = new MutationObserver(paint);
    const observer = new ResizeObserver(() => chart?.resize());

    import('./echarts')
      .then(({ init }) => {
        if (disposed) return;
        chart = init(node, null, { renderer: 'svg' });
        chartInstanceRef.current = chart;
        paint();
        observer.observe(node);
        theme.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-accent'] });
      })
      .catch(() => {
        if (!disposed) setFailed(true);
      });

    return () => {
      disposed = true;
      chartInstanceRef.current = undefined;
      theme.disconnect();
      observer.disconnect();
      chart?.dispose();
    };
  }, [option, failed]);

  useEffect(() => {
    if (!expanded || !option || typeof option !== 'object') return;
    const node = modalRef.current;
    if (!node) return;
    let chart: EChartsType | undefined;
    let disposed = false;
    const paint = () => chart?.setOption(enhanceEChartsOption(option, node), true);
    const observer = new ResizeObserver(() => chart?.resize());
    import('./echarts')
      .then(({ init }) => {
        if (disposed) return;
        chart = init(node, null, { renderer: 'svg' });
        modalChartInstanceRef.current = chart;
        paint();
        observer.observe(node);
      })
      .catch(() => undefined);
    return () => {
      disposed = true;
      modalChartInstanceRef.current = undefined;
      observer.disconnect();
      chart?.dispose();
    };
  }, [expanded, option]);

  if (failed) {
    return <div className="text-small text-muted">Could not render ECharts visualization.</div>;
  }

  const safeHeight = Math.max(360, Math.min(600, Math.round((Number(height) || 320) * 1.25)));

  return (
    <div className="grid min-w-0 gap-1">
      <div className="genui-actions justify-self-end">
        <IconButton
          size="sm"
          label="Download PNG"
          onClick={() => void exportChartPng(chartInstanceRef.current)}
        >
          <Download className="size-3.5" />
        </IconButton>
        <IconButton size="sm" label="Expand chart" onClick={() => setExpanded(true)}>
          <Expand className="size-3.5" />
        </IconButton>
      </div>
      <div ref={ref} role="img" aria-label="Interactive chart" style={{ height: safeHeight }} className="w-full" />
      <Modal
        open={expanded}
        onClose={() => setExpanded(false)}
        align="fullscreen"
        ariaLabel="Expanded interactive chart"
        className="flex flex-col"
      >
        <div className="flex items-center justify-between gap-2 border-b border-line px-4 py-3">
          <span className="truncate font-semibold text-ink">Interactive Chart</span>
          <div className="flex items-center gap-1">
            <IconButton
              label="Download PNG"
              onClick={() => void exportChartPng(modalChartInstanceRef.current ?? chartInstanceRef.current)}
            >
              <Download />
            </IconButton>
            <IconButton label="Close" onClick={() => setExpanded(false)}>
              <X />
            </IconButton>
          </div>
        </div>
        <div className="min-h-0 flex-1 bg-panel p-6">
          <div ref={modalRef} className="h-full min-h-[480px] w-full" />
        </div>
      </Modal>
    </div>
  );
}
