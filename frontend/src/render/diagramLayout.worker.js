import ELK from 'elkjs/lib/elk.bundled.js';
import { layoutDiagram } from './diagramLayout';

self.onmessage = async ({ data }) => {
  const engine = new ELK();
  const [wide, stacked] = await Promise.allSettled([
    layoutDiagram(engine, data, 'RIGHT'),
    layoutDiagram(engine, data, 'DOWN')
  ]);
  self.postMessage({ wide: wide.value || null, stacked: stacked.value || null });
};
