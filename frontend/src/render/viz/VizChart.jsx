// Charts drawn by Aryama's own SVG toolkit (render/viz). ChartView sends these
// types here; bar, line, area, pie and donut stay on Recharts for now.
import { readBlockPalette, readFontScale, useThemeKey } from '../theme';
import ComboPlot from './ComboPlot';
import FunnelPlot from './FunnelPlot';
import ScatterPlot from './ScatterPlot';
import WaterfallPlot from './WaterfallPlot';


const PLOTS = { scatter: ScatterPlot, bubble: ScatterPlot, combo: ComboPlot, waterfall: WaterfallPlot, funnel: FunnelPlot };

export function VizChart({ model, width, svgRef }) {
  useThemeKey();
  const Plot = PLOTS[model.type];
  if (!Plot) return null;
  return <Plot model={model} width={Math.max(160, width)} scale={readFontScale()} svgRef={svgRef} mono={readBlockPalette() === 'mono'} />;
}
