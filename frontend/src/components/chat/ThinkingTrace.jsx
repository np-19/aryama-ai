import { useEffect, useRef, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { PlainButton } from '../ui/ListRow';
import { cn } from '../../lib/cn';

const seconds = (from, to) => Math.max(1, Math.round((to - from) / 1000));

// What a reasoning model is thinking before it answers. Shown live while the reply
// streams; the backend does not save it.
export const ThinkingTrace = ({ text, startedAt, endedAt }) => {
  const [open, setOpen] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const bodyRef = useRef(null);
  const thinking = !endedAt;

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

  if (!text || !startedAt) return null;

  const elapsed = seconds(startedAt, endedAt || now);
  const latest = text.trim().split('\n').filter(Boolean).pop() || '';

  return (
    <div className="mb-3">
      <div className="flex items-center gap-2 py-1 text-small text-muted">
        <span
          className={cn(
            'size-1.5 shrink-0 rounded-full bg-accent',
            thinking ? 'animate-pulse' : 'opacity-75'
          )}
          aria-hidden="true"
        />
        <span>{thinking ? `Thinking · ${elapsed}s` : `Thought for ${elapsed}s`}</span>
        <PlainButton
          aria-expanded={open}
          onClick={() => setOpen((value) => !value)}
          className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-caption font-medium text-muted transition-colors hover:bg-hover hover:text-ink"
        >
          <span>{open ? 'Hide' : 'Show'}</span>
          <ChevronDown
            aria-hidden="true"
            className={cn('size-3.5 transition-transform', open && 'rotate-180')}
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
