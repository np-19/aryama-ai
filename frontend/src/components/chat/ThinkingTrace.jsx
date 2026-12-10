import { useEffect, useRef, useState } from 'react';
import { Button } from '../ui/Button';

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
    <div className="mb-3 border-l border-line pl-3">
      <div className="flex items-center gap-2 font-mono text-caption uppercase tracking-[0.12em] text-muted">
        {thinking && <span className="size-1.5 animate-pulse bg-ink" aria-hidden="true" />}
        <span>{thinking ? `Thinking · ${elapsed}s` : `Thought for ${elapsed}s`}</span>
        <Button
          variant="ghost"
          size="mini"
          mono
          aria-expanded={open}
          onClick={() => setOpen((value) => !value)}
        >
          {open ? 'Hide' : 'Show'}
        </Button>
      </div>
      {open ? (
        <div
          ref={bodyRef}
          className="mt-1 max-h-64 overflow-y-auto whitespace-pre-wrap text-sm leading-relaxed text-muted"
        >
          {text.trim()}
        </div>
      ) : (
        thinking && <p className="mt-1 truncate text-sm text-note">{latest}</p>
      )}
    </div>
  );
};
