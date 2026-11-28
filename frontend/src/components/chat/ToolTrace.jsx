import { useState } from 'react';
import { AlertTriangle, Check, ChevronDown, ChevronRight, Terminal } from 'lucide-react';
import { useUIStore } from '../../store/useUIStore';
import { cn } from '../../lib/cn';
import { formatDuration } from '../../lib/format';
import { isUtilityTool, toolLabel, toolShort } from '../../lib/constants';

const StatusIcon = ({ status }) => {
  if (status === 'running') {
    return <span className="size-1.5 animate-pulse bg-ink" />;
  }
  if (status === 'failed') {
    return <AlertTriangle className="size-3.5 text-ink" />;
  }
  return <Check className="size-3.5 text-ink" />;
};

export const ToolTrace = ({ tools = [], isStreaming = false }) => {
  // Simple utility tools (clock, calculator) are hidden from the inline message bubble
  // and accessible via the Inspector Side Panel
  const visibleTools = tools.filter((tool) => !isUtilityTool(tool.name));
  const [expanded, setExpanded] = useState(Boolean(isStreaming && visibleTools.length));
  const setActiveTool = useUIStore((state) => state.setActiveTool);

  // If only utility tools were run, suppress the inline trace completely
  if (visibleTools.length === 0) return null;

  const runningTool = visibleTools.find((tool) => tool.status === 'running');
  const totalDuration = visibleTools.reduce((total, tool) => total + (tool.duration_ms || 0), 0);

  return (
    <div className="my-3 border border-line bg-raised">
      <button
        type="button"
        onClick={() => setExpanded((value) => !value)}
        aria-expanded={expanded}
        className="flex w-full items-center justify-between gap-3 px-3 py-2 text-left transition-colors hover:bg-hover"
      >
        <span className="flex min-w-0 items-center gap-2">
          <Terminal className="size-3.5 shrink-0 text-muted" />
          <span className="truncate font-mono text-caption uppercase tracking-[0.1em] text-ink">
            {runningTool
              ? `Running ${toolLabel(runningTool.name)}`
              : `Tools / ${String(visibleTools.length).padStart(2, '0')} / ${formatDuration(totalDuration)}`}
          </span>
          {runningTool && <span className="size-1.5 shrink-0 animate-pulse bg-ink" />}
        </span>
        <span className="flex shrink-0 items-center gap-1 font-mono text-caption uppercase tracking-[0.08em] text-note">
          {expanded ? 'Hide' : 'Details'}
          {expanded ? (
            <ChevronDown className="size-3.5" />
          ) : (
            <ChevronRight className="size-3.5" />
          )}
        </span>
      </button>

      {expanded && (
        <div className="divide-y divide-line border-t border-line">
          {visibleTools.map((tool, index) => (
            <div
              key={tool.id || `${tool.name}-${index}`}
              className="flex items-center gap-2.5 px-3 py-2"
            >
              <span className="font-mono text-caption text-note">
                {String(index + 1).padStart(2, '0')}
              </span>
              <StatusIcon status={tool.status} />
              <div className="min-w-0 flex-1">
                <p className="truncate font-mono text-caption uppercase tracking-[0.06em] text-ink">
                  {toolLabel(tool.name)}
                  {tool.engine && (
                    <span className="ml-1.5 text-caption tracking-normal text-muted lowercase">
                      ({tool.engine})
                    </span>
                  )}
                </p>
                <p className="truncate font-mono text-caption text-note">
                  {toolShort(tool.name)}
                  {tool.args ? ` / ${JSON.stringify(tool.args)}` : ''}
                </p>
              </div>
              <span className="shrink-0 font-mono text-caption text-muted">
                {formatDuration(tool.duration_ms)}
              </span>
              <button
                type="button"
                onClick={() => setActiveTool(tool)}
                className={cn(
                  'shrink-0 border border-line px-1.5 py-0.5 font-mono text-caption uppercase tracking-[0.08em] text-muted transition-colors hover:border-ink hover:text-ink'
                )}
              >
                Inspect
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
