import { useState } from 'react';
import { ChevronDown, ChevronRight, Copy } from 'lucide-react';
import { toast } from 'sonner';
import { cn } from '../../lib/cn';
import { formatTime, pluralize, safeJson } from '../../lib/format';
import { cleanTurnPrompt } from '../../lib/inspector';
import { Button } from '../ui/Button';
import { Highlighted } from '../ui/Highlighted';
import { ListRow } from '../ui/ListRow';
import { Tag } from '../ui/Tag';

// Detail views show the full status; one-line rows use StatusDot.
export { StatusTag as StatusBadge } from '../ui/Tag';

const DOT_STYLES = {
  running: 'animate-pulse bg-accent',
  completed: 'bg-note',
  failed: 'bg-danger'
};

/** Compact status for one-line rows; the full StatusBadge stays in detail views. */
export const StatusDot = ({ status = 'completed' }) => (
  <span
    role="img"
    aria-label={status}
    title={status}
    className={cn('size-1.5 shrink-0', DOT_STYLES[status] || DOT_STYLES.completed)}
  />
);

/** Shared one-line row for the inspector lists; the whole row opens the detail view. */
export const TimelineRow = ({ onClick, title, children }) => (
  <ListRow density="compact" onClick={onClick} title={title} className="pl-2.5">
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
        <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-words border border-code-line bg-code-bg p-3 font-mono text-caption leading-5 text-code-ink">
          {text ? <Highlighted code={text} lang={isJson ? 'json' : lang} /> : emptyText}
        </pre>
      ) : (
        <div className="max-h-80 overflow-auto whitespace-pre-wrap break-words border border-line bg-raised p-3 text-small leading-6 text-ink">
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
    <div className="divide-y divide-line">
      {/* 1. Latest / Live Turn - Rendered prominently on top */}
      <section className="bg-raised/40">
        <div className="flex min-h-8 items-center gap-2 border-b border-line px-3 py-1.5 font-mono text-caption text-note">
          <span className="shrink-0 font-semibold uppercase tracking-[0.12em] text-ink">
            {latestTurn.isStaged ? 'Staged' : `Turn ${String(latestTurn.turnNumber).padStart(2, '0')}`}
          </span>
          {latestTurn.isStaged ? (
            <Tag tone="inverse">Ready</Tag>
          ) : (
            latestTurn.isLive && (
              <Tag tone="inverse">
                <span className="size-1 animate-pulse bg-current" />
                Live
              </Tag>
            )
          )}
          <span
            className="min-w-0 flex-1 truncate font-sans text-small text-muted"
            title={latestTurn.prompt ? cleanTurnPrompt(latestTurn.prompt) : undefined}
          >
            {latestTurn.prompt &&
              (latestTurn.isStaged
                ? latestTurn.prompt
                : `\u201C${cleanTurnPrompt(latestTurn.prompt)}\u201D`)}
          </span>
          <span className="shrink-0 uppercase">
            {pluralize(latestItems.length, unitSingular, unitPlural)}
            {latestTurn.createdAt ? ` · ${formatTime(latestTurn.createdAt)}` : ''}
          </span>
        </div>

        {latestItems.length === 0 ? (
          <div className="px-3 py-4 text-center font-mono text-caption text-note">
            {emptyTurnMessage}
          </div>
        ) : (
          <div className="divide-y divide-line">
            {latestItems.map((item, idx) => renderItem(item, idx, { compact: false }))}
          </div>
        )}
      </section>

      {/* 2. Previous Turns Accordion */}
      {previousTurns.length > 0 && (
        <section>
          <div className="flex items-center justify-between bg-raised px-3 py-2">
            <span className="label">Previous turns</span>
            <span className="meta">{previousTurns.length}</span>
          </div>

          <div className="divide-y divide-line">
            {previousTurns.map((turn) => {
              const isExpanded = Boolean(expandedTurns[turn.id]);
              const turnItems = getItems(turn);
              const cleaned = cleanTurnPrompt(turn.prompt);

              return (
                <div key={turn.id} className="border-b border-line last:border-b-0">
                  <ListRow
                    onClick={() => toggleTurn(turn.id)}
                    aria-expanded={isExpanded}
                    className="justify-between pl-2.5"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-caption font-medium uppercase tracking-[0.1em] text-ink">
                          Turn {String(turn.turnNumber).padStart(2, '0')}
                        </span>
                        <span className="font-mono text-caption text-note">
                          {pluralize(turnItems.length, unitSingular, unitPlural)}
                        </span>
                      </div>
                      {cleaned && (
                        <p
                          className="mt-0.5 truncate text-small text-muted"
                          title={cleaned}
                        >
                          &ldquo;{cleaned}&rdquo;
                        </p>
                      )}
                    </div>

                    <span className="flex shrink-0 items-center text-muted">
                      {isExpanded ? (
                        <ChevronDown className="size-3.5" />
                      ) : (
                        <ChevronRight className="size-3.5" />
                      )}
                    </span>
                  </ListRow>

                  {isExpanded && (
                    <div className="border-t border-line bg-raised/30">
                      {turnItems.length === 0 ? (
                        <div className="px-3 py-3 text-center font-mono text-caption text-note">
                          {emptyTurnMessage}
                        </div>
                      ) : (
                        <div className="divide-y divide-line">
                          {turnItems.map((item, idx) => renderItem(item, idx, { compact: true }))}
                        </div>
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
