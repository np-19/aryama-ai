import { Activity, ChevronRight } from 'lucide-react';
import { useUIStore } from '../../store/useUIStore';
import { formatDuration, formatTime } from '../../lib/format';
import { isUtilityTool, toolLabel, toolShort } from '../../lib/constants';
import { evidenceLabel } from '../../lib/toolBlocks';
import { cleanTurnPrompt } from '../../lib/inspector';
import { Tag } from '../ui/Tag';
import { CopyTextBlock, type InspectorTool, type InspectorTurn, StatusBadge, StatusDot } from './TurnTimeline';

export const ActivityPanel = ({ turn }: { turn?: InspectorTurn | null }) => {
  const activeTool = useUIStore((state) => state.activeTool) as InspectorTool | null;
  const setActiveTool = useUIStore((state) => state.setActiveTool);
  const clearActiveTool = useUIStore((state) => state.clearActiveTool);

  const turnLabel = `Turn ${String(turn?.turnNumber || 1).padStart(2, '0')}`;

  if (activeTool) {
    const workspace = activeTool.name === 'execute_python_code'
      ? activeTool.result as { activity?: { tool: string; ms: number; failed: boolean }[] } | null
      : null;
    return (
      <div className="inspector-detail-stack">
        <nav className="inspector-breadcrumb" aria-label="Tool breadcrumb">
          <button type="button" className="inspector-crumb-link" onClick={clearActiveTool}>
            {turnLabel}
          </button>
          <span aria-hidden="true">/</span>
          <span className="truncate text-ink">{activeTool.name}</span>
        </nav>

        <div className="inspector-detail-heading flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h3 className="mb-1.5 break-words font-mono text-small font-semibold text-ink">
              {activeTool.name}
            </h3>
            <div className="flex flex-wrap items-center gap-1.5">
              <Tag>{toolShort(activeTool.name)}</Tag>
              {activeTool.engine && <Tag>{activeTool.engine}</Tag>}
              {isUtilityTool(activeTool.name) && <Tag tone="subtle">Utility</Tag>}
            </div>
            <p className="mt-1.5 text-caption text-muted">
              {toolLabel(activeTool.name, activeTool.status)}
            </p>
          </div>
          <div className="flex shrink-0 flex-col items-end gap-1">
            <StatusBadge status={activeTool.status} />
            {evidenceLabel(activeTool) && <Tag tone="subtle">{evidenceLabel(activeTool)}</Tag>}
            <span className="meta text-caption tabular-nums">
              {formatDuration(activeTool.duration_ms)}
            </span>
          </div>
        </div>

        {Array.isArray(workspace?.activity) && workspace.activity.length > 0 && (
          <section aria-label="Workspace reads" className="flex flex-col gap-2">
            <h4 className="text-small font-semibold">Workspace reads</h4>
            {workspace.activity.map((read, index) => (
              <div key={index} className="flex items-center justify-between gap-2 text-caption">
                <span>{toolLabel(read.tool, read.failed ? 'failed' : 'completed')}</span>
                <span className="tabular-nums">{read.failed ? 'Failed' : formatDuration(read.ms)}</span>
              </div>
            ))}
          </section>
        )}
        <CopyTextBlock label="Input arguments" value={activeTool.args} isJson />
        <CopyTextBlock label="Observation" value={activeTool.result} isJson />
      </div>
    );
  }

  if (!turn) {
    return (
      <div className="inspector-empty">
        <Activity aria-hidden="true" className="size-5 text-muted" />
        <h3 className="mt-3 text-body font-semibold">No activity yet</h3>
        <p className="mt-1 text-small text-muted">Tool calls and their results appear here as you chat.</p>
      </div>
    );
  }

  const tools = turn.tools || [];
  const cleanedPrompt = cleanTurnPrompt(turn.prompt);
  const totalMs = tools.reduce((sum, t) => sum + (Number(t.duration_ms) || 0), 0);

  return (
    <div className="inspector-section-stack">
      <div className="inspector-turn-meta">
        <div className="inspector-section-heading flex flex-wrap items-baseline justify-between gap-x-2">
          <h3>{turn.isStaged ? 'Ready to send' : turnLabel}</h3>
          <span className="meta text-caption tabular-nums">
            {turn.createdAt && !turn.isStaged && <time dateTime={turn.createdAt}>{formatTime(turn.createdAt)}</time>}
            {totalMs > 0 ? `${turn.createdAt && !turn.isStaged ? ' · ' : ''}${formatDuration(totalMs)}` : ''}
          </span>
        </div>
        {cleanedPrompt && (
          <p className="mt-1 line-clamp-3 break-words text-small text-ink-soft" title={cleanedPrompt}>
            {cleanedPrompt}
          </p>
        )}
      </div>

      <div className="inspector-list-block">
        <h4 className="inspector-list-heading">Tool Steps ({tools.length})</h4>
        {tools.length === 0 ? (
          <p className="inspector-inline-empty">No tools executed for this turn.</p>
        ) : (
          <ol className="inspector-flow-list">
            {tools.map((tool, idx) => (
              <li key={tool.id || `${tool.name}-${idx}`}>
                <button
                  type="button"
                  className="inspector-flow-item"
                  onClick={() => setActiveTool(tool as unknown as Record<string, unknown>)}
                  title={`Inspect ${tool.name}`}
                >
                  <span className="inspector-step" aria-hidden="true">{String(idx + 1).padStart(2, '0')}</span>
                  <StatusDot status={tool.status} />
                  <div className="min-w-0 flex-1 text-left">
                    <div className="break-words font-mono text-small font-medium text-ink">{tool.name}</div>
                    <div className="text-caption text-muted">
                      {toolLabel(tool.name, tool.status)}
                      {tool.engine ? ` · ${tool.engine}` : ''}
                      {isUtilityTool(tool.name) ? ' · Utility' : ''}
                    </div>
                  </div>
                  {tool.duration_ms != null && (
                    <span className="shrink-0 font-mono text-caption tabular-nums text-note">
                      {formatDuration(tool.duration_ms)}
                    </span>
                  )}
                  <ChevronRight className="size-3.5 shrink-0 text-note" aria-hidden="true" />
                </button>
              </li>
            ))}
          </ol>
        )}
      </div>
    </div>
  );
};
