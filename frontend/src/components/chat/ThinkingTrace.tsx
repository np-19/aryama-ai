import { useEffect, useRef, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { PlainButton } from '../ui/ListRow';
import { cn } from '../../lib/cn';

const formatSeconds = (ms: number | null | undefined): string => {
  if (ms === null || ms === undefined || !Number.isFinite(Number(ms))) return '';
  const secs = Math.max(1, Math.round(Number(ms) / 1000));
  if (secs >= 60) {
    return `${Math.floor(secs / 60)}m ${secs % 60}s`;
  }
  return `${secs}s`;
};

export interface ThinkingTraceProps {
  text?: string | null;
  startedAt?: number | null;
  endedAt?: number | null;
  durationMs?: number | null;
  isStreaming?: boolean;
}

// What a reasoning model thought before answering. Shown live while streaming
// and kept collapsed above the reply once saved.
export const ThinkingTrace = ({
  text,
  startedAt,
  endedAt,
  durationMs = null,
  isStreaming = false
}: ThinkingTraceProps) => {
  const [open, setOpen] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const bodyRef = useRef<HTMLDivElement>(null);
  const thinking = Boolean(isStreaming && startedAt && !endedAt);

  useEffect(() => {
    if (!thinking) return undefined;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [thinking]);

  // Keep the newest thinking in view while it streams.
  useEffect(() => {
    if (open && thinking && bodyRef.current) {
      bodyRef.current.scrollTop = bodyRef.current.scrollHeight;
    }
  }, [open, thinking, text]);

  if (!text || !text.trim()) return null;

  const elapsedMs =
    startedAt != null
      ? Math.max(0, (endedAt || now) - startedAt)
      : durationMs;
  const elapsedLabel = formatSeconds(elapsedMs);
  const latest = text.trim().split('\n').filter(Boolean).pop() || '';

  return (
    <div data-testid="thinking-trace" className="mb-3">
      <div className="flex items-center">
        <PlainButton
          aria-expanded={open}
          onClick={() => setOpen((value) => !value)}
          className="inline-flex min-w-0 items-center gap-2 rounded-md py-1 pr-2 text-left text-small text-muted transition-colors hover:text-ink"
        >
          <span
            className={cn(
              'size-1.5 shrink-0 rounded-full',
              thinking ? 'animate-pulse bg-accent' : 'bg-line-strong'
            )}
            aria-hidden="true"
          />
          <span className="font-medium">
            {thinking ? 'Thinking' : elapsedLabel ? `Thought for ${elapsedLabel}` : 'Thought'}
          </span>
          {thinking && elapsedLabel && (
            <span className="font-mono text-caption tabular-nums text-faint">
              {elapsedLabel}
            </span>
          )}
          <ChevronDown
            aria-hidden="true"
            className={cn('size-3.5 shrink-0 text-faint transition-transform duration-150', open && 'rotate-180')}
          />
        </PlainButton>
      </div>
      {open ? (
        <div
          ref={bodyRef}
          className="chat-air-trace-panel max-h-64 overflow-y-auto whitespace-pre-wrap text-small leading-relaxed text-muted"
        >
          {text.trim()}
        </div>
      ) : (
        thinking && <p className="mt-0.5 truncate pl-3.5 text-small text-faint">{latest}</p>
      )}
    </div>
  );
};
