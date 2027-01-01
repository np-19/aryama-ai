import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import Chart, { EChartsOptionView } from './Chart';

beforeAll(() => {
  if (typeof globalThis.ResizeObserver === 'undefined') {
    globalThis.ResizeObserver = class ResizeObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
});

const mockDispose = vi.fn();
const mockSetOption = vi.fn();
const mockResize = vi.fn();
const mockInit = vi.fn((..._args: unknown[]) => ({
  setOption: mockSetOption,
  resize: mockResize,
  dispose: mockDispose,
  getDom: () => document.createElement('div'),
  getWidth: () => 640,
  getHeight: () => 360,
  getDataURL: () => 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=',
}));

vi.mock('./echarts', () => ({
  init: (...args: unknown[]) => mockInit(...args),
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('Chart', () => {
  it('toggles between plot and data table, opens expanded modal, and disposes instances cleanly', async () => {
    const { unmount } = render(
      <Chart
        kind="bar"
        labels={['Q1', 'Q2']}
        seriesNames={['Revenue']}
        values={[[10, 20]]}
        unit="USD"
      />
    );

    await waitFor(() => expect(mockInit).toHaveBeenCalledTimes(1));
    expect(mockSetOption).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Expand chart' }));
    await waitFor(() => expect(mockInit).toHaveBeenCalledTimes(2));
    expect(screen.getByRole('dialog', { name: 'Revenue' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(mockDispose).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByRole('button', { name: 'Data' }));
    expect(screen.getByRole('table')).toBeInTheDocument();
    expect(screen.getByText('10 USD')).toBeInTheDocument();

    unmount();
    expect(mockDispose).toHaveBeenCalledTimes(2);
  });

  it('renders EChartsOptionView and opens its shared expanded modal', async () => {
    render(
      <EChartsOptionView
        option={{
          xAxis: { type: 'category', data: ['A', 'B'] },
          yAxis: { type: 'value' },
          series: [{ type: 'line', data: [1, 2] }],
        }}
      />
    );

    await waitFor(() => expect(mockInit).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole('button', { name: 'Expand chart' }));
    await waitFor(() => expect(mockInit).toHaveBeenCalledTimes(2));
    expect(screen.getByRole('dialog', { name: 'Expanded interactive chart' })).toBeInTheDocument();
  });
});
