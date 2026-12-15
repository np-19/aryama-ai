import { useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { useUIStore } from '../../store/useUIStore';
import { toolLabel } from '../../lib/constants';
import { cn } from '../../lib/cn';
import {
  formatStepDuration,
  stepDetail,
  stepsTitle,
  visibleSteps
} from '../../lib/toolBlocks';
import { PlainButton } from '../ui/ListRow';

// Whisper-quiet trace trigger for tool calls. Open while the turn is working;
// once done, collapses to a minimal single-line trigger above the reply.

const GLYPH = { running: '▣', failed: '✕', completed: '■' };

const StepLine = ({ tool, onOpen }) => {
  const status = tool.status === 'running' || tool.status === 'failed' ? tool.status : 'completed';
  const detail = stepDetail(tool);
  return (
    <li>
      <PlainButton
        onClick={() => onOpen(tool)}
        title={`Open ${toolLabel(tool.name)} in the Inspector`}
        data-status={status}
        className={cn(
          'flex w-full min-w-0 items-baseline gap-2.5 rounded-lg px-2 py-1 text-left transition-colors hover:bg-hover',
          status === 'running' ? 'text-ink' : 'text-ink-soft'
        )}
      >
        <span
          aria-hidden="true"
          className={cn(
            'inline-block w-[1.1em] shrink-0 overflow-hidden text-center text-[11px]',
            status === 'running' ? 'animate-pulse text-accent' : status === 'failed' ? 'text-danger' : 'text-accent'
          )}
        >
          {GLYPH[status]}
        </span>
        <span className="sr-only">{status}: </span>
        <span className="shrink-0 font-medium">{toolLabel(tool.name, status)}</span>
        <span className="min-w-0 flex-1 truncate font-mono text-caption text-muted">{detail}</span>
        <span
          className={cn('ml-auto shrink-0 font-mono text-caption tabular-nums', status === 'failed' ? 'text-danger' : 'text-faint')}
        >
          {status === 'failed' ? 'failed' : status === 'running' ? '' : formatStepDuration(tool.duration_ms)}
        </span>
      </PlainButton>
    </li>
  );
};

export const StepsBlock = ({ tools = [], isStreaming = false }) => {
  const steps = visibleSteps(tools);
  const [userOpen, setUserOpen] = useState(null);
  const setActiveTool = useUIStore((state) => state.setActiveTool);

  if (steps.length === 0) return null;

  const working = isStreaming && steps.some((tool) => tool.status === 'running');
  const open = userOpen ?? isStreaming;
  const failed = steps.filter((tool) => tool.status === 'failed').length;

  return (
    <section
      data-testid="steps"
      data-kind="steps"
      className="mb-3"
    >
      <div className="flex min-w-0 items-center gap-2 py-1">
        <span
          aria-hidden="true"
          className={cn(
            'size-1.5 shrink-0 rounded-full',
            failed ? 'bg-danger' : working ? 'animate-pulse bg-accent' : 'bg-accent/75'
          )}
        />
        <span className="text-small text-muted">{stepsTitle(steps, working)}</span>
        {failed ? (
          <span data-testid="steps-status" className="font-mono text-caption text-danger">
            {failed} failed
          </span>
        ) : null}
        <span data-testid="steps-toggle" className="inline-flex items-center">
          <PlainButton
            onClick={() => setUserOpen(!open)}
            aria-pressed={open}
            className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-caption font-medium text-muted transition-colors hover:bg-hover hover:text-ink"
          >
            <span>{open ? 'Hide' : 'Steps'}</span>
            <ChevronDown
              aria-hidden="true"
              className={cn('size-3.5 transition-transform', open && 'rotate-180')}
            />
          </PlainButton>
        </span>
      </div>
      <ol
        data-testid="steps-list"
        data-fold={open ? undefined : 'hidden'}
        className="chat-air-trace-panel m-0 list-none space-y-0.5 text-small leading-relaxed"
      >
        {steps.map((tool, index) => (
          <StepLine key={tool.id || `${tool.name}-${index}`} tool={tool} onOpen={setActiveTool} />
        ))}
      </ol>
    </section>
  );
};
