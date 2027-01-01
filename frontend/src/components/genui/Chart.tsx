import { useEffect, useRef, useState, type DependencyList, type RefObject } from 'react';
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

function useEChartsInstance(
  containerRef: RefObject<HTMLDivElement | null>,
  enabled: boolean,
  getOption: (node: HTMLElement) => Record<string, unknown>,
  deps: DependencyList,
  onError?: () => void
): RefObject<EChartsType | undefined> {
  const instanceRef = useRef<EChartsType | undefined>(undefined);
  const getOptionRef = useRef(getOption);
  const onErrorRef = useRef(onError);
  getOptionRef.current = getOption;
  onErrorRef.current = onError;

  useEffect(() => {
    if (!enabled) return;
    const node = containerRef.current;
    if (!node) return;
    let chart: EChartsType | undefined;
    let disposed = false;

    const paint = () => {
      if (!chart) return;
      chart.setOption(getOptionRef.current(node), true);
    };
    const theme = new MutationObserver(paint);
    const observer = new ResizeObserver(() => chart?.resize());

    import('./echarts')
      .then(({ init }) => {
        if (disposed) return;
        chart = init(node, null, { renderer: 'svg' });
        instanceRef.current = chart;
        paint();
        observer.observe(node);
        theme.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-accent'] });
      })
      .catch(() => {
        if (!disposed) onErrorRef.current?.();
      });

    return () => {
      disposed = true;
      instanceRef.current = undefined;
      theme.disconnect();
      observer.disconnect();
      chart?.dispose();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [containerRef, enabled, ...deps]);

  return instanceRef;
}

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

interface ExpandedChartModalProps {
  open: boolean;
  onClose: () => void;
  title: string;
  ariaLabel: string;
  minHeightClass: string;
  containerRef: RefObject<HTMLDivElement | null>;
  onDownloadPng: () => void;
}

function ExpandedChartModal({
  open,
  onClose,
  title,
  ariaLabel,
  minHeightClass,
  containerRef,
  onDownloadPng,
}: ExpandedChartModalProps) {
  return (
    <Modal
      open={open}
      onClose={onClose}
      align="fullscreen"
      ariaLabel={ariaLabel}
      className="flex flex-col"
    >
      <div className="flex items-center justify-between gap-2 border-b border-line px-4 py-3">
        <span className="truncate font-semibold text-ink">{title}</span>
        <div className="flex items-center gap-1">
          <IconButton label="Download PNG" onClick={onDownloadPng}>
            <Download />
          </IconButton>
          <IconButton label="Close" onClick={onClose}>
            <X />
          </IconButton>
        </div>
      </div>
      <div className="min-h-0 flex-1 bg-panel p-6">
        <div ref={containerRef} className={`h-full ${minHeightClass} w-full`} />
      </div>
    </Modal>
  );
}

export default function Chart(props: ChartProps) {
  const { kind, labels = [], seriesNames = [], values = [], unit } = props;
  const ref = useRef<HTMLDivElement>(null);
  const modalRef = useRef<HTMLDivElement>(null);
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

  const chartInstanceRef = useEChartsInstance(
    ref,
    valid && !table && !failed,
    (node) => buildOptions(props, node),
    [kind, labels, seriesNames, values, unit, props],
    () => setFailed(true)
  );
  const modalChartInstanceRef = useEChartsInstance(
    modalRef,
    expanded && valid,
    (node) => buildOptions(props, node),
    [props]
  );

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

      <ExpandedChartModal
        open={expanded}
        onClose={() => setExpanded(false)}
        title={seriesNames.join(' · ') || 'Chart'}
        ariaLabel={seriesNames.join(', ') || 'Expanded chart'}
        minHeightClass="min-h-[460px]"
        containerRef={modalRef}
        onDownloadPng={() => void exportChartPng(modalChartInstanceRef.current ?? chartInstanceRef.current)}
      />
    </div>
  );
}

export function EChartsOptionView({ option, height = 340 }: EChartsOptionViewProps) {
  const ref = useRef<HTMLDivElement>(null);
  const modalRef = useRef<HTMLDivElement>(null);
  const [failed, setFailed] = useState(false);
  const [expanded, setExpanded] = useState(false);

  const hasValidOption = Boolean(option && typeof option === 'object');
  const chartInstanceRef = useEChartsInstance(
    ref,
    hasValidOption && !failed,
    (node) => enhanceEChartsOption(option!, node),
    [option],
    () => setFailed(true)
  );
  const modalChartInstanceRef = useEChartsInstance(
    modalRef,
    expanded && hasValidOption,
    (node) => enhanceEChartsOption(option!, node),
    [option]
  );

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
      <ExpandedChartModal
        open={expanded}
        onClose={() => setExpanded(false)}
        title="Interactive Chart"
        ariaLabel="Expanded interactive chart"
        minHeightClass="min-h-[480px]"
        containerRef={modalRef}
        onDownloadPng={() => void exportChartPng(modalChartInstanceRef.current ?? chartInstanceRef.current)}
      />
    </div>
  );
}
