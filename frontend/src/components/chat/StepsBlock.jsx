import { useState } from 'react';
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

// One mono line per tool call, from the message's tool events. Open while the
// turn is working; once done only the header shows, with a Steps/Hide toggle.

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
          'flex w-full min-w-0 items-baseline gap-2.5 py-0.5 text-left transition-colors hover:bg-hover',
          status === 'running' ? 'text-ink' : 'text-ink-soft'
        )}
      >
        <span
          aria-hidden="true"
          className={cn(
            // Fixed width: ▣ and ✕ fall back to another font than ■.
            'inline-block w-[1.1em] shrink-0 overflow-hidden text-center',
            status === 'running' ? 'text-warning' : status === 'failed' ? 'text-danger' : 'text-success'
          )}
        >
          {GLYPH[status]}
        </span>
        <span className="sr-only">{status}: </span>
        <span className="shrink-0">{toolLabel(tool.name, status)}</span>
        <span className="min-w-0 flex-1 truncate text-muted">{detail}</span>
        <span
          className={cn('ml-auto shrink-0', status === 'failed' ? 'text-danger' : 'text-note')}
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
      className="my-(--flow-block) border border-line bg-panel"
    >
      <div className="flex min-w-0 items-center gap-3 px-3 py-1.5">
        <span className="meta text-muted">{stepsTitle(steps, working)}</span>
        {failed ? (
          <span data-testid="steps-status" className="meta text-danger">
            {failed} failed
          </span>
        ) : null}
        <span data-testid="steps-toggle" className="ml-auto">
          <PlainButton
            onClick={() => setUserOpen(!open)}
            aria-pressed={open}
            className="font-mono text-caption uppercase tracking-[0.08em] text-muted transition-colors hover:text-ink"
          >
            {open ? 'Hide' : 'Steps'}
          </PlainButton>
        </span>
      </div>
      <ol
        data-testid="steps-list"
        data-fold={open ? undefined : 'hidden'}
        className="m-0 list-none border-t border-line px-3 py-2 font-mono text-block leading-[1.6]"
      >
        {steps.map((tool, index) => (
          <StepLine key={tool.id || `${tool.name}-${index}`} tool={tool} onOpen={setActiveTool} />
        ))}
      </ol>
    </section>
  );
};
