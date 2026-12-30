import { useState } from 'react';
import { AlertCircle, Check, ChevronDown, ChevronRight, Loader2 } from 'lucide-react';
import { useUIStore } from '../../store/useUIStore';
import { toolLabel } from '../../lib/constants';
import { cn } from '../../lib/cn';
import {
  formatStepDuration,
  stepDetail,
  stepsDuration,
  stepsTitle,
  visibleSteps
} from '../../lib/toolBlocks';
import type { NormalizedTool } from '../../lib/inspector';
import { PlainButton } from '../ui/ListRow';

// Minimal disclosure trace for tool calls. Open while the turn is working;
// once done, collapses to a single quiet line above the reply.

type StepStatus = 'running' | 'failed' | 'completed';

const StepIcon = ({ status }: { status: StepStatus }) => {
  if (status === 'running') {
    return <Loader2 aria-hidden="true" className="size-3.5 shrink-0 animate-spin text-accent" strokeWidth={2} />;
  }
  if (status === 'failed') {
    return <AlertCircle aria-hidden="true" className="size-3.5 shrink-0 text-danger" strokeWidth={2} />;
  }
  return <Check aria-hidden="true" className="size-3.5 shrink-0 text-muted" strokeWidth={2} />;
};

interface StepLineProps {
  tool: NormalizedTool;
  onOpen: (tool: NormalizedTool) => void;
}

const StepLine = ({ tool, onOpen }: StepLineProps) => {
  const status: StepStatus = tool.status === 'running' || tool.status === 'failed' ? tool.status : 'completed';
  const detail = stepDetail(tool);

  return (
    <li>
      <PlainButton
        onClick={() => onOpen(tool)}
        title={`Open ${toolLabel(tool.name)} in the Inspector`}
        data-status={status}
        className={cn(
          'group flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-1 text-left transition-colors hover:bg-hover',
          status === 'running' ? 'text-ink' : 'text-ink-soft'
        )}
      >
        <StepIcon status={status} />
        <span className="sr-only">{status}: </span>
        <span className="shrink-0 text-small font-medium text-ink">
          {toolLabel(tool.name, status)}
        </span>
        {detail && (
          <span className="min-w-0 flex-1 truncate text-caption text-muted">
            {detail}
          </span>
        )}
        <span
          className={cn(
            'ml-auto shrink-0 font-mono text-caption tabular-nums',
            status === 'failed' ? 'text-danger' : 'text-faint'
          )}
        >
          {status === 'failed' ? 'failed' : status === 'running' ? '' : formatStepDuration(tool.duration_ms)}
        </span>
        <ChevronRight
          aria-hidden="true"
          className="size-3 shrink-0 text-faint opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100"
        />
      </PlainButton>
    </li>
  );
};

export interface StepsBlockProps {
  tools?: NormalizedTool[];
  isStreaming?: boolean;
}

export const StepsBlock = ({ tools = [], isStreaming = false }: StepsBlockProps) => {
  const steps = visibleSteps(tools);
  const [userOpen, setUserOpen] = useState<boolean | null>(null);
  const setActiveTool = useUIStore((state) => state.setActiveTool);

  if (steps.length === 0) return null;

  const working = isStreaming && steps.some((tool) => tool.status === 'running');
  const open = userOpen ?? isStreaming;
  const failed = steps.filter((tool) => tool.status === 'failed').length;
  const totalDuration = working ? '' : stepsDuration(steps);

  return (
    <section
      data-testid="steps"
      data-kind="steps"
      className="mb-3"
    >
      <div data-testid="steps-toggle" className="flex items-center">
        <PlainButton
          onClick={() => setUserOpen(!open)}
          aria-expanded={open}
          className="inline-flex min-w-0 items-center gap-2 rounded-md py-1 pr-2 text-left text-small text-muted transition-colors hover:text-ink"
        >
          <span
            aria-hidden="true"
            className={cn(
              'size-1.5 shrink-0 rounded-full',
              failed ? 'bg-danger' : working ? 'animate-pulse bg-accent' : 'bg-line-strong'
            )}
          />
          <span className="font-medium">{stepsTitle(steps, working)}</span>
          {totalDuration && (
            <span className="font-mono text-caption tabular-nums text-faint">
              {totalDuration}
            </span>
          )}
          {failed ? (
            <span data-testid="steps-status" className="font-mono text-caption text-danger">
              {failed} failed
            </span>
          ) : null}
          <ChevronDown
            aria-hidden="true"
            className={cn('size-3.5 shrink-0 text-faint transition-transform duration-150', open && 'rotate-180')}
          />
        </PlainButton>
      </div>

      <ol
        data-testid="steps-list"
        data-fold={open ? undefined : 'hidden'}
        className="chat-steps-rail m-0 list-none space-y-0.5 text-small"
      >
        {steps.map((tool, index) => (
          <StepLine
            key={tool.id || `${tool.name}-${index}`}
            tool={tool}
            onOpen={(item) => setActiveTool(item as unknown as Record<string, unknown>)}
          />
        ))}
      </ol>
    </section>
  );
};
