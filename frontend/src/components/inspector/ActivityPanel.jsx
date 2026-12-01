import { ArrowLeft } from 'lucide-react';
import { Button } from '../ui/Button';
import { useUIStore } from '../../store/useUIStore';
import { useChatStore } from '../../store/useChatStore';
import { useSessionDetail } from '../../hooks/useSessions';
import { useActiveSession } from '../../hooks/useActiveSession';
import { useInspectorTimeline } from '../../hooks/useInspectorTimeline';
import { formatDuration } from '../../lib/format';
import { isUtilityTool, toolLabel, toolShort } from '../../lib/constants';
import { CopyTextBlock, StatusBadge, StatusDot, TimelineRow, TurnTimeline } from './TurnTimeline';

export const ActivityPanel = () => {
  const { sessionId, enabled } = useActiveSession();
  const sessionQuery = useSessionDetail(sessionId, { enabled });
  const activeTool = useUIStore((state) => state.activeTool);
  const setActiveTool = useUIStore((state) => state.setActiveTool);
  const clearActiveTool = useUIStore((state) => state.clearActiveTool);
  const currentTools = useChatStore((state) => state.currentTools);
  const currentImages = useChatStore((state) => state.currentImages);
  const isStreaming = useChatStore((state) => state.isStreaming);
  const activePrompt = useChatStore((state) => state.activePrompt);
  const activeAttachments = useChatStore((state) => state.activeAttachments);

  const { turns } = useInspectorTimeline({
    messages: sessionQuery.data?.messages || [],
    isStreaming,
    activePrompt,
    currentTools,
    currentImages,
    activeAttachments
  });

  if (activeTool) {
    return (
      <div className="space-y-4 p-3">
        <Button
          variant="ghost"
          size="sm"
          className="-ml-1"
          onClick={clearActiveTool}
        >
          <ArrowLeft className="size-3.5" />
          All activity
        </Button>

        <div className="flex items-start justify-between gap-3">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <p className="label">{toolShort(activeTool.name)}</p>
              {activeTool.engine && (
                <span className="border border-line bg-raised px-1 py-0.5 font-mono text-caption uppercase tracking-[0.1em] text-muted">
                  {activeTool.engine}
                </span>
              )}
              {isUtilityTool(activeTool.name) && (
                <span className="border border-line px-1 py-0.5 font-mono text-caption uppercase tracking-[0.1em] text-note">
                  Utility
                </span>
              )}
            </div>
            <h3 className="mt-1 font-mono text-body font-semibold tracking-[-0.01em]">
              {activeTool.name}
            </h3>
            <p className="mt-0.5 text-small text-muted">
              {toolLabel(activeTool.name)}
            </p>
          </div>
          <div className="flex flex-col items-end gap-1.5">
            <StatusBadge status={activeTool.status} />
            <span className="meta text-caption">
              {formatDuration(activeTool.duration_ms)}
            </span>
          </div>
        </div>

        <CopyTextBlock label="Input arguments" value={activeTool.args} isJson />
        <CopyTextBlock label="Observation" value={activeTool.result} isJson />

      </div>
    );
  }

  if (turns.length === 0) {
    return (
      <div className="p-5">
        <p className="label">No tool activity yet</p>
        <p className="mt-2 text-small leading-6 text-muted">
          Run a task or question. Any tools used during each conversation turn
          (including utility tools like Clock & Calculator) will appear here
          with their arguments and execution traces.
        </p>
        <div className="mt-5 border border-line bg-raised p-3">
          <p className="label">Available tools</p>
          <p className="mt-2 font-mono text-caption leading-6 text-muted">
            TIME · CALC · WEB · READ · CODE · RAG · HIST · MEM
          </p>
        </div>
      </div>
    );
  }

  return (
    <TurnTimeline
      turns={turns}
      getItems={(turn) => turn.tools}
      unitSingular="tool"
      unitPlural="tools"
      emptyTurnMessage="No tools executed for this turn"
      renderItem={(tool, idx) => (
        <TimelineRow
          key={tool.id || `${tool.name}-${idx}`}
          onClick={() => setActiveTool(tool)}
          title={`Inspect ${tool.name}`}
        >
          <StatusDot status={tool.status} />
          <span className="truncate font-mono text-small font-medium text-ink">{tool.name}</span>
          {tool.engine && (
            <span className="shrink-0 border border-line px-1 font-mono text-caption uppercase leading-4 tracking-[0.08em] text-muted">
              {tool.engine}
            </span>
          )}
          {isUtilityTool(tool.name) && (
            <span className="shrink-0 border border-line px-1 font-mono text-caption uppercase leading-4 tracking-[0.08em] text-note">
              Utility
            </span>
          )}
          <span className="ml-auto shrink-0 pl-1 font-mono text-caption text-note">
            {tool.duration_ms ? formatDuration(tool.duration_ms) : ''}
          </span>
        </TimelineRow>
      )}
    />
  );
};
