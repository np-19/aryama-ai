import { Controls, ReactFlow, ViewportPortal, useReactFlow } from '@xyflow/react';
import '@xyflow/react/dist/style.css';

function fitDiagram(instance, layout) {
  void instance.fitBounds({ x: 0, y: 0, width: layout.width, height: layout.height }, { padding: '18px' });
}

function DiagramControls({ layout }) {
  const instance = useReactFlow();
  return <Controls showInteractive={false} onFitView={() => fitDiagram(instance, layout)} />;
}

export default function ExpandedDiagram({ layout, children }) {
  return (
    <div
      className="relative h-[clamp(220px,54dvh,620px)] min-w-0 overflow-hidden rounded-bench border border-line
        [--xy-controls-button-background-color:var(--panel)] [--xy-controls-button-background-color-hover:var(--hover)]
        [--xy-controls-button-border-color:var(--line)] [--xy-controls-button-color:var(--ink)]
        [--xy-controls-button-color-hover:var(--ink)]"
    >
      <ReactFlow
        aria-label="Diagram canvas"
        minZoom={0.05}
        maxZoom={3}
        onInit={(instance) => fitDiagram(instance, layout)}
        nodesDraggable={false}
        nodesConnectable={false}
        elementsSelectable={false}
        zoomOnDoubleClick={false}
      >
        <ViewportPortal><div className="pointer-events-auto">{children}</div></ViewportPortal>
        <DiagramControls layout={layout} />
      </ReactFlow>
    </div>
  );
}
