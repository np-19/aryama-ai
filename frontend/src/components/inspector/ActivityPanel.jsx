import { ArrowLeft, Terminal } from 'lucide-react';
import { Button } from '../ui/Button';
import { useUIStore } from '../../store/useUIStore';
import { useChatStore } from '../../store/useChatStore';
import { useSessionDetail } from '../../hooks/useSessions';
import { useActiveSession } from '../../hooks/useActiveSession';
import { useInspectorTimeline } from '../../hooks/useInspectorTimeline';
import { cn } from '../../lib/cn';
import { formatDuration } from '../../lib/format';
import { isUtilityTool, toolLabel, toolShort } from '../../lib/constants';
import { CopyTextBlock, StatusBadge, TurnTimeline } from './TurnTimeline';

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

        <div className="border border-line bg-raised p-3">
          <p className="label">Audit</p>
          <p className="mt-1.5 text-small leading-5 text-muted">
            This execution is recorded in the server-side audit ledger with its
            arguments, result, latency, and integrity hash.
          </p>
        </div>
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
      icon={Terminal}
      unitSingular="tool"
      unitPlural="tools"
      latestCountSuffix="executed"
      emptyTurnMessage="No tools executed for this turn"
      renderTurnMeta={(_, tools) =>
        tools.length > 0 ? (
          <span>
            {formatDuration(tools.reduce((acc, t) => acc + (t.duration_ms || 0), 0))}
          </span>
        ) : null
      }
      renderItem={(tool, idx, { compact }) => (
        <div
          key={tool.id || `${tool.name}-${idx}`}
          className={cn(
            'group flex items-center justify-between gap-3 transition-colors hover:bg-hover',
            compact ? 'px-3 py-2' : 'px-3 py-2.5'
          )}
        >
          <div className={cn('flex min-w-0 flex-1 items-center', compact ? 'gap-2' : 'gap-2.5')}>
            <StatusBadge status={tool.status} />
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <span
                  className={cn(
                    'truncate font-mono font-medium text-ink',
                    compact ? 'text-small' : 'text-small'
                  )}
                >
                  {tool.name}
                </span>
                {tool.engine && (
                  <span
                    className={cn(
                      'border border-line bg-raised px-1 font-mono uppercase tracking-[0.08em] text-muted',
                      compact ? 'text-caption' : 'text-caption'
                    )}
                  >
                    {tool.engine}
                  </span>
                )}
                {isUtilityTool(tool.name) && (
                  <span
                    className={cn(
                      'border border-line px-1 font-mono uppercase tracking-[0.08em] text-note',
                      compact ? 'text-caption' : 'text-caption'
                    )}
                  >
                    Utility
                  </span>
                )}
              </div>
              {tool.duration_ms && (
                <span
                  className={cn(
                    'meta block truncate font-mono text-note',
                    compact ? 'text-caption' : 'text-caption'
                  )}
                >
                  {formatDuration(tool.duration_ms)}
                </span>
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={() => setActiveTool(tool)}
            className={cn(
              'shrink-0 border border-line py-0.5 font-mono text-caption uppercase tracking-[0.08em] text-muted transition-colors hover:border-ink hover:text-ink',
              compact ? 'px-1.5' : 'px-2'
            )}
          >
            Inspect
          </button>
        </div>
      )}
    />
  );
};
