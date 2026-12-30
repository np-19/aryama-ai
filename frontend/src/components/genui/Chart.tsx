import { useEffect, useRef, useState } from 'react';
import type { EChartsCoreOption, EChartsType } from 'echarts/core';
import { ChartNoAxesCombined, Download, Expand, Table2, X } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '../ui/Button';
import { IconButton } from '../ui/IconButton';
import { Modal } from '../ui/Modal';
import { getChartPalette } from './bridge';
import { GenUITable } from './primitives';

export type ChartKind =
  | 'bar'
  | 'stackedBar'
  | 'horizontalBar'
  | 'line'
  | 'area'
  | 'stackedArea'
  | 'pie'
  | 'donut'
  | 'scatter'
  | 'heatmap'
  | 'radar'
  | 'funnel'
  | 'gauge';

export interface ChartProps {
  kind: ChartKind | string;
  labels?: Array<string | number>;
  seriesNames?: string[];
  values?: number[][];
  unit?: string;
}

export interface EChartsOptionViewProps {
  option: EChartsCoreOption | null | undefined;
  height?: number;
}

export function formatCompactNumber(value: unknown): string {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num)) return String(value ?? '');
  const abs = Math.abs(num);
  if (abs === 0) return '0';
  const trim = (n: number): string => (Number.isInteger(n) ? String(n) : n.toFixed(1).replace(/\.0$/, ''));
  if (abs >= 1e12) return `${trim(num / 1e12)}T`;
  if (abs >= 1e9) return `${trim(num / 1e9)}B`;
  if (abs >= 1e6) return `${trim(num / 1e6)}M`;
  if (abs >= 1e3) return `${trim(num / 1e3)}k`;
  if (abs < 1 && abs > 0) return num.toPrecision(2).replace(/\.?0+$/, '');
  return Number.isInteger(num) ? String(num) : num.toFixed(2).replace(/\.?0+$/, '');
}

function readChartTheme(_node: HTMLElement) {
  const root = document.documentElement;
  const cs = getComputedStyle(root);
  const read = (name: string, fallback: string) => cs.getPropertyValue('--' + name).trim() || fallback;
  const isDark = root.dataset.theme === 'dark';
  const ink = read('ink', isDark ? '#f2f4f8' : '#20242b');
  const muted = read('muted', isDark ? '#b8c1cf' : '#535d6b');
  const line = read('line', isDark ? '#313131' : '#e2e6ec');
  const lineStrong = read('line-strong', isDark ? '#4b5565' : '#b8c2d1');
  const stageBg = read('genui-surface-bg', isDark ? '#212121' : '#ffffff');
  const accent = read('accent', isDark ? '#60a5fa' : '#2563eb');
  const palette = getChartPalette(isDark, accent);
  const tooltipStyle = {
    confine: true,
    renderMode: 'html' as const,
    backgroundColor: read('surface-secondary', isDark ? '#262626' : '#f7f8fa'),
    borderColor: line,
    borderWidth: 1,
    padding: [10, 14],
    textStyle: { color: ink, fontSize: 12.5, fontFamily: '"Overpass", ui-sans-serif, system-ui, sans-serif' },
    extraCssText: 'border-radius: 8px;'
  };
  return { isDark, ink, muted, line, lineStrong, stageBg, accent, palette, tooltipStyle };
}

function buildOptions(
  { kind, labels = [], seriesNames = [], values = [], unit }: ChartProps,
  node: HTMLElement
): EChartsCoreOption {
  const { isDark, ink, muted, line, lineStrong, stageBg, accent, palette, tooltipStyle } = readChartTheme(node);
  const pie = kind === 'pie' || kind === 'donut';
  const scatter = kind === 'scatter';
  const heatmap = kind === 'heatmap';
  const radar = kind === 'radar';
  const funnel = kind === 'funnel';
  const gauge = kind === 'gauge';
  const horizontalBar = kind === 'horizontalBar';
  const isLine = kind === 'line' || kind === 'area' || kind === 'stackedArea';
  const stacked = kind === 'stackedBar' || kind === 'stackedArea';
  const isArea = kind === 'area' || kind === 'stackedArea';

  const axis = {
    axisLabel: {
      color: muted,
      fontSize: 12,
      hideOverlap: true,
      margin: 10,
      formatter: (val: unknown) => formatCompactNumber(val)
    },
    axisTick: { show: false },
    axisLine: { show: false },
    splitLine: { lineStyle: { color: line, type: 'solid' as const } }
  };

  const baseCommon = {
    animation: !window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches,
    animationDuration: 320,
    animationEasing: 'cubicOut' as const,
    color: palette,
    textStyle: { color: ink, fontFamily: '"Overpass", ui-sans-serif, system-ui, sans-serif' }
  };

  if (radar) {
    const maxVal = Math.max(1, ...values.flat().map((n) => Number(n) || 0));
    return {
      ...baseCommon,
      tooltip: { ...tooltipStyle, trigger: 'item' },
      legend: {
        type: 'scroll',
        top: 2,
        icon: 'circle',
        itemWidth: 9,
        itemHeight: 9,
        itemGap: 16,
        textStyle: { color: ink, fontSize: 12.5, fontWeight: 500 },
        pageTextStyle: { color: ink }
      },
      radar: {
        center: ['50%', '55%'],
        radius: '64%',
        indicator: labels.map((name) => ({ name: String(name), max: Math.ceil(maxVal * 1.15) })),
        axisName: { color: muted, fontSize: 12 },
        splitLine: { lineStyle: { color: line } },
        splitArea: { show: false },
        axisLine: { lineStyle: { color: lineStrong } }
      },
      series: [
        {
          type: 'radar',
          data: values.map((row, i) => ({
            name: seriesNames[i],
            value: row.map((v) => Number(v) || 0),
            areaStyle: { opacity: 0.18 },
            lineStyle: { width: 2.5 }
          }))
        }
      ]
    };
  }

  if (funnel) {
    return {
      ...baseCommon,
      tooltip: {
        ...tooltipStyle,
        trigger: 'item',
        valueFormatter: (v: unknown) => `${formatCompactNumber(v)}${unit ? ` ${unit}` : ''}`
      },
      legend: {
        type: 'scroll',
        top: 2,
        icon: 'circle',
        itemWidth: 9,
        itemHeight: 9,
        itemGap: 14,
        textStyle: { color: ink, fontSize: 12.5, fontWeight: 500 },
        pageTextStyle: { color: ink }
      },
      series: [
        {
          name: seriesNames[0] || 'Funnel',
          type: 'funnel',
          left: '12%',
          right: '12%',
          top: 44,
          bottom: 18,
          label: { color: ink, formatter: '{b}: {c}' },
          data: labels.map((name, j) => ({ name: String(name), value: Number(values[0]?.[j]) || 0 }))
        }
      ]
    };
  }

  if (gauge) {
    const val = Number(values[0]?.[0]) || 0;
    const max = Math.max(100, val);
    return {
      ...baseCommon,
      tooltip: { ...tooltipStyle, trigger: 'item' },
      series: [
        {
          type: 'gauge',
          min: 0,
          max,
          progress: { show: true, width: 16, roundCap: true },
          axisLine: { roundCap: true, lineStyle: { width: 16, color: [[1, line]] } },
          axisTick: { show: false },
          splitLine: { length: 8, lineStyle: { color: lineStrong } },
          axisLabel: { color: muted, distance: 20, formatter: (v: unknown) => formatCompactNumber(v) },
          title: { color: muted, fontSize: 13.5, offsetCenter: [0, '68%'] },
          detail: {
            color: ink,
            fontSize: 24,
            fontWeight: 600,
            offsetCenter: [0, '40%'],
            formatter: unit ? `{value} ${unit}` : '{value}'
          },
          data: [{ value: val, name: String(labels[0] || seriesNames[0] || '') }]
        }
      ]
    };
  }

  if (heatmap) {
    const flat = values.flat().filter((n) => typeof n === 'number' && Number.isFinite(n));
    const min = flat.length ? Math.min(...flat) : 0;
    const max = flat.length ? Math.max(...flat) : 1;
    const data: Array<[number, number, number]> = [];
    values.forEach((row, yIdx) => {
      row.forEach((val, xIdx) => {
        data.push([xIdx, yIdx, Number(val) || 0]);
      });
    });
    return {
      ...baseCommon,
      tooltip: {
        ...tooltipStyle,
        position: 'top',
        trigger: 'item',
        valueFormatter: (v: unknown) => `${formatCompactNumber(v)}${unit ? ` ${unit}` : ''}`
      },
      grid: { left: 12, right: 16, top: 18, bottom: 54, containLabel: true },
      xAxis: { ...axis, type: 'category', data: labels, axisLabel: { color: muted, fontSize: 12 }, splitArea: { show: true } },
      yAxis: { ...axis, type: 'category', data: seriesNames, axisLabel: { color: muted, fontSize: 12 }, splitArea: { show: true } },
      visualMap: {
        min,
        max: max === min ? min + 1 : max,
        calculable: false,
        orient: 'horizontal',
        left: 'center',
        bottom: 4,
        textStyle: { color: muted },
        inRange: { color: [isDark ? 'rgba(96, 165, 250, 0.16)' : '#dbeafe', accent] }
      },
      series: [
        {
          type: 'heatmap',
          data,
          label: { show: data.length <= 42, color: ink, fontSize: 11.5 }
        }
      ]
    };
  }

  const showLegend = seriesNames.length > 1 || pie;
  const softLineWash = isLine && !isArea && values.length <= 4;

  return {
    ...baseCommon,
    tooltip: {
      ...tooltipStyle,
      trigger: pie || scatter ? 'item' : 'axis',
      axisPointer: pie || scatter
        ? undefined
        : {
            type: isLine ? 'line' : 'shadow',
            lineStyle: { color: muted, width: 1, type: 'dashed' },
            shadowStyle: { color: isDark ? 'rgba(255,255,255,0.04)' : 'rgba(15,23,42,0.04)' }
          },
      valueFormatter: (v: unknown) => `${formatCompactNumber(v)}${unit ? ` ${unit}` : ''}`
    },
    ...(showLegend && {
      legend: {
        type: 'scroll',
        bottom: 4,
        left: 'center',
        icon: 'circle',
        itemWidth: 9,
        itemHeight: 9,
        itemGap: 16,
        textStyle: { color: ink, fontSize: 12.5, fontWeight: 500 },
        pageTextStyle: { color: ink }
      }
    }),
    ...(!pie && {
      grid: { left: 8, right: 12, top: 12, bottom: showLegend ? 40 : 8, containLabel: true },
      xAxis: horizontalBar
        ? { ...axis, type: 'value' }
        : scatter
          ? { ...axis, type: 'value', scale: true }
          : {
              ...axis,
              type: 'category',
              data: labels,
              axisLabel: { color: muted, fontSize: 12, hideOverlap: true, margin: 10 },
              splitLine: { show: false }
            },
      yAxis: horizontalBar
        ? {
            ...axis,
            type: 'category',
            data: labels,
            axisLabel: { color: muted, fontSize: 12, hideOverlap: true, margin: 10 },
            splitLine: { show: false }
          }
        : { ...axis, type: 'value' }
    }),
    series: values.map((row, i) => {
      const seriesColor = palette[i % palette.length];
      const isBar = !isLine && !pie && !scatter;
      return {
        name: seriesNames[i],
        type: isArea ? 'line' : horizontalBar || kind === 'stackedBar' ? 'bar' : pie ? 'pie' : kind,
        ...(stacked && { stack: 'total' }),
        ...(isBar && {
          barMaxWidth: 68,
          itemStyle: {
            borderRadius: stacked ? 0 : horizontalBar ? [0, 8, 8, 0] : [8, 8, 0, 0]
          }
        }),
        ...(isLine && {
          smooth: 0.32,
          symbol: 'circle',
          symbolSize: 7,
          lineStyle: { width: 2.75 },
          itemStyle: { borderColor: stageBg, borderWidth: 1.5 },
          emphasis: { focus: 'series' }
        }),
        ...((isArea || softLineWash) && {
          areaStyle: {
            opacity: isArea ? (isDark ? 0.24 : 0.18) : (isDark ? 0.12 : 0.08),
            color: {
              type: 'linear',
              x: 0,
              y: 0,
              x2: 0,
              y2: 1,
              colorStops: [
                { offset: 0, color: seriesColor },
                { offset: 1, color: 'transparent' }
              ]
            }
          }
        }),
        ...(pie && {
          radius: kind === 'donut' ? ['48%', '76%'] : ['34%', '74%'],
          center: ['50%', '47%'],
          itemStyle: { borderRadius: 6, borderColor: stageBg, borderWidth: 2 },
          label: { show: false }
        }),
        data: row.map((value, j) =>
          pie ? { name: labels[j], value } : scatter ? [Number(labels[j]), value] : value
        )
      };
    })
  };
}

function enhanceAxis(
  axisItem: Record<string, unknown>,
  isDark: boolean,
  muted: string,
  line: string
): Record<string, unknown> {
  const existingLabel = (axisItem.axisLabel as Record<string, unknown> | undefined) || {};
  const existingLine = (axisItem.axisLine as Record<string, unknown> | undefined) || {};
  const existingSplit = (axisItem.splitLine as Record<string, unknown> | undefined) || {};
  const axisType = String(axisItem.type || '');
  const isNumeric = axisType === 'value' || axisType === 'log';
  const hasName = typeof axisItem.name === 'string' && axisItem.name.trim().length > 0;

  return {
    ...axisItem,
    axisTick: axisItem.axisTick ?? { show: false },
    axisLine: {
      ...existingLine,
      lineStyle: {
        color: line,
        ...((existingLine.lineStyle as Record<string, unknown> | undefined) || {})
      }
    },
    splitLine: {
      ...existingSplit,
      lineStyle: {
        color: line,
        type: 'dashed',
        opacity: isDark ? 0.5 : 0.78,
        ...((existingSplit.lineStyle as Record<string, unknown> | undefined) || {})
      }
    },
    axisLabel: {
      color: muted,
      fontSize: 12,
      hideOverlap: true,
      margin: 10,
      ...(isNumeric && !existingLabel.formatter
        ? { formatter: (v: unknown) => formatCompactNumber(v) }
        : {}),
      ...existingLabel
    },
    ...(hasName && !axisItem.nameLocation
      ? {
          nameGap: axisItem.nameGap ?? 14,
          nameTextStyle: {
            color: muted,
            fontSize: 11.5,
            padding: [0, 0, 4, 0],
            ...((axisItem.nameTextStyle as Record<string, unknown> | undefined) || {})
          }
        }
      : {})
  };
}

export function enhanceEChartsOption(rawOption: EChartsCoreOption, node: HTMLElement): EChartsCoreOption {
  const { isDark, ink, muted, line, stageBg, palette, tooltipStyle } = readChartTheme(node);
  const opt = rawOption as Record<string, unknown>;

  const rawSeries = opt.series;
  const seriesList = Array.isArray(rawSeries)
    ? (rawSeries as Array<Record<string, unknown>>)
    : rawSeries && typeof rawSeries === 'object'
      ? [rawSeries as Record<string, unknown>]
      : [];

  const hasCartesian = Boolean(opt.xAxis || opt.yAxis);
  const hasNamedMultiSeries = seriesList.length > 1 && seriesList.some((s) => typeof s?.name === 'string' && s.name.trim());
  const shouldShowLegend = opt.legend !== undefined ? opt.legend !== false : hasNamedMultiSeries;

  const enhancedLegend =
    opt.legend === false
      ? undefined
      : opt.legend && typeof opt.legend === 'object'
        ? {
            type: 'scroll',
            icon: 'circle',
            itemWidth: 9,
            itemHeight: 9,
            itemGap: 14,
            ...(opt.legend as Record<string, unknown>),
            textStyle: {
              color: ink,
              fontSize: 12.5,
              fontWeight: 500,
              ...(((opt.legend as Record<string, unknown>).textStyle as Record<string, unknown> | undefined) || {})
            }
          }
        : hasNamedMultiSeries
          ? {
              type: 'scroll',
              top: 2,
              left: 0,
              icon: 'circle',
              itemWidth: 9,
              itemHeight: 9,
              itemGap: 16,
              textStyle: { color: ink, fontSize: 12.5, fontWeight: 500 },
              pageTextStyle: { color: ink }
            }
          : undefined;

  const yAxes = Array.isArray(opt.yAxis) ? opt.yAxis : opt.yAxis ? [opt.yAxis] : [];
  const hasYAxisName = yAxes.some(
    (ax) => ax && typeof ax === 'object' && typeof (ax as Record<string, unknown>).name === 'string' && String((ax as Record<string, unknown>).name).trim().length > 0
  );

  const enhancedGrid = hasCartesian
    ? opt.grid && typeof opt.grid === 'object' && !Array.isArray(opt.grid)
      ? {
          containLabel: true,
          ...(opt.grid as Record<string, unknown>)
        }
      : opt.grid ?? {
          top: shouldShowLegend ? (hasYAxisName ? 64 : 50) : (hasYAxisName ? 40 : 28),
          left: 14,
          right: 20,
          bottom: 24,
          containLabel: true
        }
    : opt.grid;

  const mapAxis = (ax: unknown) => {
    if (!ax) return ax;
    if (Array.isArray(ax)) {
      return ax.map((item) => (item && typeof item === 'object' ? enhanceAxis(item as Record<string, unknown>, isDark, muted, line) : item));
    }
    if (typeof ax === 'object') {
      return enhanceAxis(ax as Record<string, unknown>, isDark, muted, line);
    }
    return ax;
  };

  const enhancedSeries = Array.isArray(rawSeries)
    ? seriesList.map((s, idx) => {
        if (!s || typeof s !== 'object') return s;
        const type = String(s.type || '');
        const seriesColor = palette[idx % palette.length];
        if (type === 'line') {
          return {
            smooth: s.smooth ?? 0.3,
            symbol: s.symbol ?? 'circle',
            symbolSize: s.symbolSize ?? 7,
            ...s,
            lineStyle: {
              width: 2.75,
              ...((s.lineStyle as Record<string, unknown> | undefined) || {})
            },
            itemStyle: {
              borderColor: stageBg,
              borderWidth: 1.5,
              ...((s.itemStyle as Record<string, unknown> | undefined) || {})
            },
            emphasis: {
              focus: 'series',
              ...((s.emphasis as Record<string, unknown> | undefined) || {})
            },
            ...(s.areaStyle === undefined && seriesList.length <= 5
              ? {
                  areaStyle: {
                    opacity: isDark ? 0.14 : 0.09,
                    color: {
                      type: 'linear',
                      x: 0,
                      y: 0,
                      x2: 0,
                      y2: 1,
                      colorStops: [
                        { offset: 0, color: seriesColor },
                        { offset: 1, color: 'transparent' }
                      ]
                    }
                  }
                }
              : {})
          };
        }
        if (type === 'bar') {
          return {
            barMaxWidth: 68,
            ...s,
            itemStyle: {
              borderRadius: [7, 7, 0, 0],
              ...((s.itemStyle as Record<string, unknown> | undefined) || {})
            }
          };
        }
        return s;
      })
    : rawSeries;

  const rawTooltip = (opt.tooltip && typeof opt.tooltip === 'object' ? opt.tooltip : {}) as Record<string, unknown>;

  return {
    animation: true,
    animationDuration: 300,
    animationEasing: 'cubicOut',
    color: palette,
    textStyle: { color: ink, fontFamily: '"Overpass", ui-sans-serif, system-ui, sans-serif' },
    ...opt,
    ...(enhancedLegend !== undefined ? { legend: enhancedLegend } : {}),
    ...(enhancedGrid !== undefined ? { grid: enhancedGrid } : {}),
    ...(opt.xAxis !== undefined ? { xAxis: mapAxis(opt.xAxis) } : {}),
    ...(opt.yAxis !== undefined ? { yAxis: mapAxis(opt.yAxis) } : {}),
    ...(enhancedSeries !== undefined ? { series: enhancedSeries } : {}),
    tooltip: {
      ...tooltipStyle,
      trigger: hasCartesian ? 'axis' : 'item',
      valueFormatter: (v: unknown) => formatCompactNumber(v),
      ...rawTooltip,
      renderMode: 'html',
      confine: true
    }
  } as EChartsCoreOption;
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
