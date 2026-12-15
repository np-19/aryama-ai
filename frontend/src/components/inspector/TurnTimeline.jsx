import { useState } from 'react';
import { ChevronDown, ChevronRight, Copy } from 'lucide-react';
import { toast } from 'sonner';
import { cn } from '../../lib/cn';
import { formatTime, pluralize, safeJson } from '../../lib/format';
import { cleanTurnPrompt } from '../../lib/inspector';
import { Button } from '../ui/Button';
import { Highlighted } from '../ui/Highlighted';
import { ListRow } from '../ui/ListRow';

// Detail views show the full status; one-line rows use StatusDot.
export { StatusTag as StatusBadge } from '../ui/Tag';

const DOT_STYLES = {
  running: 'animate-pulse bg-accent',
  completed: 'bg-note',
  failed: 'bg-danger'
};

/* A station on the traverse: done is filled ink, the live one is flagged. */
const STATION_STATE = {
  running: 'now',
  failed: 'failed',
  completed: 'done'
};

/** Compact status for one-line rows; the full StatusBadge stays in detail views. */
export const StatusDot = ({ status = 'completed' }) => (
  <span
    role="img"
    aria-label={status}
    title={status}
    className={cn('status-dot size-1.5 shrink-0 rounded-full', DOT_STYLES[status] || DOT_STYLES.completed)}
  />
);

/** Shared one-line row for the inspector lists; the whole row opens the detail view. */
export const TimelineRow = ({ onClick, title, children }) => (
  <ListRow density="compact" onClick={onClick} title={title} className="rounded-bench pl-2.5">
    {children}
    <ChevronRight className="size-3 shrink-0 text-note group-hover:text-ink" />
  </ListRow>
);

export const CopyTextBlock = ({
  label,
  value,
  isJson = false,
  lang,
  monospace = true,
  emptyText = '—'
}) => {
  const [copied, setCopied] = useState(false);
  const text = isJson ? safeJson(value) : value || '';

  const copy = async () => {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      toast.error('Could not copy to clipboard.');
    }
  };

  return (
    <section>
      <div className="mb-1.5 flex items-center justify-between">
        <span className="label">{label}</span>
        {text && (
          <Button variant="ghost" size="mini" mono onClick={copy} className="-mr-1.5">
            <Copy />
            {copied ? 'Copied' : 'Copy'}
          </Button>
        )}
      </div>
      {monospace ? (
        <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-words rounded-surface border border-code-line bg-code-bg p-3 font-mono text-caption leading-5 text-code-ink">
          {text ? <Highlighted code={text} lang={isJson ? 'json' : lang} /> : emptyText}
        </pre>
      ) : (
        <div className="max-h-80 overflow-auto whitespace-pre-wrap break-words rounded-surface border border-line bg-raised p-3 text-small leading-6 text-ink">
          {text || emptyText}
        </div>
      )}
    </section>
  );
};

export const TurnTimeline = ({
  turns = [],
  getItems,
  renderItem,
  unitSingular = 'item',
  unitPlural = 'items',
  emptyTurnMessage = 'No items for this turn'
}) => {
  const [expandedTurns, setExpandedTurns] = useState({});

  const toggleTurn = (turnId) => {
    setExpandedTurns((prev) => ({
      ...prev,
      [turnId]: !prev[turnId]
    }));
  };

  const reversedTurns = [...turns].reverse();
  const latestTurn = reversedTurns[0];
  const previousTurns = reversedTurns.slice(1);

  if (!latestTurn) return null;

  const latestItems = getItems(latestTurn);

  return (
    <div className="pb-4">
      <section>
        <header className="border-b border-line px-4 pb-2 pt-3">
          <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-1">
            <h3 className="label text-ink">
              {latestTurn.isStaged ? 'Ready to send' : `Turn ${latestTurn.turnNumber}`}
            </h3>
            <span className="meta text-caption tabular-nums">
              {pluralize(latestItems.length, unitSingular, unitPlural)}
              {latestTurn.createdAt && !latestTurn.isStaged ? ` · ${formatTime(latestTurn.createdAt)}` : ''}
            </span>
          </div>
          {latestTurn.prompt && (
            <p className="mt-1 line-clamp-2 break-words text-caption text-muted" title={cleanTurnPrompt(latestTurn.prompt)}>
              {cleanTurnPrompt(latestTurn.prompt)}
            </p>
          )}
        </header>
        {latestItems.length > 0 ? (
          <div className="station-traverse">
            {latestItems.map((item, idx) => (
              <div className="station" data-state={STATION_STATE[item.status] || 'done'} key={item.id || idx}>
                <span className="station-node" aria-hidden="true" />
                <div className="min-w-0">{renderItem(item, idx)}</div>
              </div>
            ))}
          </div>
        ) : (
          <p className="px-4 py-3 text-small text-muted">{emptyTurnMessage}</p>
        )}
      </section>

      {previousTurns.length > 0 && (
        <section className="mt-5">
          <h3 className="label px-4">Earlier turns</h3>
          <div className="mt-1.5 border-t border-line">
            {previousTurns.map((turn) => {
              const isExpanded = Boolean(expandedTurns[turn.id]);
              const turnItems = getItems(turn);
              const cleaned = cleanTurnPrompt(turn.prompt);

              return (
                <div key={turn.id} className="border-b border-line">
                  <ListRow
                    onClick={() => toggleTurn(turn.id)}
                    aria-expanded={isExpanded}
                    className="justify-between px-4 py-2"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-baseline gap-2">
                        <span className="font-mono text-caption font-medium text-ink">
                          {String(turn.turnNumber).padStart(2, '0')}
                        </span>
                        <span className="meta text-caption">{pluralize(turnItems.length, unitSingular, unitPlural)}</span>
                      </div>
                      {cleaned && <p className="mt-0.5 truncate text-caption text-muted" title={cleaned}>{cleaned}</p>}
                    </div>
                    {isExpanded ? <ChevronDown className="size-3.5 shrink-0" /> : <ChevronRight className="size-3.5 shrink-0" />}
                  </ListRow>

                  {isExpanded && (
                    <div className="space-y-1 border-t border-line p-1">
                      {turnItems.length === 0 ? (
                        <p className="px-2 py-2 text-small text-muted">{emptyTurnMessage}</p>
                      ) : (
                        turnItems.map((item, idx) => renderItem(item, idx))
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      )}
    </div>
  );
};
