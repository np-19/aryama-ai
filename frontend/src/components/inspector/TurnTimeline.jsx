import { useState } from 'react';
import { ChevronDown, ChevronRight, Copy } from 'lucide-react';
import { toast } from 'sonner';
import { cn } from '../../lib/cn';
import { formatTime, pluralize, safeJson } from '../../lib/format';
import { cleanTurnPrompt } from '../../lib/inspector';

const STATUS_STYLES = {
  running: 'border-ink bg-inverse text-inverse-ink',
  completed: 'border-line-strong text-ink',
  failed: 'border-dashed border-ink text-ink'
};

export const StatusBadge = ({ status }) => (
  <span
    className={cn(
      'inline-flex h-5 shrink-0 items-center gap-1 border px-1.5 font-mono text-caption uppercase tracking-[0.12em]',
      STATUS_STYLES[status] || STATUS_STYLES.completed
    )}
  >
    {status === 'running' && <span className="size-1 animate-pulse bg-current" />}
    {status || 'completed'}
  </span>
);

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
  <button
    type="button"
    onClick={onClick}
    title={title}
    className="group flex min-h-7 w-full items-center gap-2 px-3 py-1 text-left transition-colors hover:bg-hover"
  >
    {children}
    <ChevronRight className="size-3 shrink-0 text-note group-hover:text-ink" />
  </button>
);

export const CopyTextBlock = ({
  label,
  value,
  isJson = false,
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
          <button
            type="button"
            onClick={copy}
            className="flex items-center gap-1 font-mono text-caption uppercase tracking-[0.1em] text-muted hover:text-ink"
          >
            <Copy className="size-3" />
            {copied ? 'Copied' : 'Copy'}
          </button>
        )}
      </div>
      {monospace ? (
        <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-words border border-code-line bg-code-bg p-3 font-mono text-caption leading-5 text-code-ink">
          {text || emptyText}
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
            <span className="shrink-0 border border-ink bg-inverse px-1 uppercase tracking-[0.1em] text-inverse-ink">
              Ready
            </span>
          ) : (
            latestTurn.isLive && (
              <span className="flex shrink-0 items-center gap-1 border border-ink bg-inverse px-1 uppercase tracking-[0.1em] text-inverse-ink">
                <span className="size-1 animate-pulse bg-current" />
                Live
              </span>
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
                  <button
                    type="button"
                    onClick={() => toggleTurn(turn.id)}
                    aria-expanded={isExpanded}
                    className="flex w-full items-center justify-between gap-3 px-3 py-2.5 text-left transition-colors hover:bg-hover"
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
                  </button>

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
