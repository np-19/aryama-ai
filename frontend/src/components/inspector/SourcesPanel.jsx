import { ArrowLeft, BookOpen, ExternalLink } from 'lucide-react';
import { Button } from '../ui/Button';
import { useUIStore } from '../../store/useUIStore';
import { formatBytes } from '../../lib/format';
import { Tag } from '../ui/Tag';
import { CopyTextBlock, TimelineRow, TurnTimeline } from './TurnTimeline';

export const SourcesPanel = ({ sourceTurns }) => {
  const activeSource = useUIStore((state) => state.activeSource);
  const setActiveSource = useUIStore((state) => state.setActiveSource);
  const clearActiveSource = useUIStore((state) => state.clearActiveSource);

  if (activeSource) {
    return (
      <div className="space-y-4 p-4">
        <Button
          variant="ghost"
          size="sm"
          className="-ml-1"
          onClick={clearActiveSource}
        >
          <ArrowLeft className="size-3.5" />
          All sources
        </Button>

        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <Tag>{activeSource.badge}</Tag>
              {activeSource.engine && (
                <Tag>{activeSource.engine}</Tag>
              )}
              {activeSource.page !== null && activeSource.page !== undefined && (
                <Tag>Page {activeSource.page}</Tag>
              )}
            </div>
            <h3 className="mt-1.5 break-words text-body font-semibold leading-snug tracking-[-0.01em] text-ink">
              {activeSource.title}
            </h3>
            <p className="mt-0.5 text-small text-muted">
              {activeSource.subtitle}
              {activeSource.size ? ` · ${formatBytes(activeSource.size)}` : ''}
            </p>
          </div>
        </div>

        {activeSource.url && (
          <div className="flex items-center justify-between gap-2 rounded-surface border border-line bg-raised px-3 py-2">
            <span className="truncate font-mono text-caption text-muted" title={activeSource.url}>
              {activeSource.url}
            </span>
            <a
              href={activeSource.url}
              target="_blank"
              rel="noreferrer"
              className="inline-flex shrink-0 items-center gap-1 text-small text-ink underline decoration-line-strong underline-offset-2 hover:decoration-ink"
            >
              Open
              <ExternalLink className="size-2.5" />
            </a>
          </div>
        )}

        {activeSource.content ? (
          <CopyTextBlock
            label={
              activeSource.kind === 'attachment'
                ? 'Extracted document text'
                : activeSource.kind === 'rag'
                  ? 'Cited passage'
                  : activeSource.kind === 'article'
                    ? 'Fetched page content'
                    : 'Search snippet'
            }
            value={activeSource.content}
            monospace={false}
          />
        ) : (
          <div className="rounded-surface border border-line bg-raised p-3">
            <p className="label">Attachment status</p>
            <p className="mt-1.5 text-small leading-5 text-muted">
              {activeSource.status || 'Attached to conversation turn.'}
            </p>
          </div>
        )}

        <div className="rounded-surface border border-line bg-raised p-3">
          <p className="label">Provenance</p>
          <p className="mt-1.5 font-mono text-caption leading-5 text-muted">
            Turn {String(activeSource.turnNumber || 1).padStart(2, '0')} · {activeSource.badge}
            {activeSource.status ? ` · ${activeSource.status}` : ''}
          </p>
        </div>
      </div>
    );
  }

  const visibleTurns = sourceTurns.filter(
    (turn) => turn.sources.length > 0 || (turn.isLive && !turn.isStaged)
  );

  if (visibleTurns.length === 0) {
    return (
      <div className="inspector-empty">
        <BookOpen aria-hidden="true" className="size-5 text-muted" />
        <h3 className="mt-3 text-body font-semibold">No sources yet</h3>
        <p className="mt-1 text-small text-muted">Attachments and sources used in this chat appear here.</p>
      </div>
    );
  }

  return (
    <TurnTimeline
      turns={visibleTurns}
      getItems={(turn) => turn.sources}
      unitSingular="source"
      unitPlural="sources"
      emptyTurnMessage="No sources referenced in this turn yet"
      renderItem={(source, idx) => {
        const metaLine = [
          source.subtitle,
          source.size ? formatBytes(source.size) : null,
          source.engine || null
        ]
          .filter(Boolean)
          .join(' · ');
        const aside = source.subtitle || (source.size ? formatBytes(source.size) : '');

        return (
          <TimelineRow
            key={source.id || `${source.kind}-${idx}`}
            onClick={() => setActiveSource(source)}
            title={metaLine ? `${source.title} · ${metaLine}` : source.title}
          >
            <Tag>{source.badge}</Tag>
            <span className="min-w-0 flex-1 truncate text-small font-medium text-ink">
              {source.title}
            </span>
            {aside && (
              <span className="max-w-[40%] shrink-0 truncate font-mono text-caption text-note">
                {aside}
              </span>
            )}
          </TimelineRow>
        );
      }}
    />
  );
};
