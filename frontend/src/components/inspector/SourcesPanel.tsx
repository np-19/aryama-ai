import { BookOpen, ChevronRight, ExternalLink } from 'lucide-react';
import { useUIStore } from '../../store/useUIStore';
import { formatBytes } from '../../lib/format';
import { Tag } from '../ui/Tag';
import { CopyTextBlock, type InspectorSource, type InspectorTurn } from './TurnTimeline';

export const SourcesPanel = ({ turn }: { turn?: InspectorTurn | null }) => {
  const activeSource = useUIStore((state) => state.activeSource) as InspectorSource | null;
  const setActiveSource = useUIStore((state) => state.setActiveSource);
  const clearActiveSource = useUIStore((state) => state.clearActiveSource);

  const turnNumber = activeSource?.turnNumber || turn?.turnNumber || 1;
  const turnLabel = `Turn ${String(turnNumber).padStart(2, '0')}`;

  if (activeSource) {
    return (
      <div className="inspector-detail-stack">
        <nav className="inspector-breadcrumb" aria-label="Source breadcrumb">
          <button type="button" className="inspector-crumb-link" onClick={clearActiveSource}>
            {turnLabel}
          </button>
          <span aria-hidden="true">/</span>
          <span className="truncate text-ink">{activeSource.title}</span>
        </nav>

        <div className="inspector-detail-heading">
          <div className="inspector-section-heading mb-2">
            <h3>{activeSource.title}</h3>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <Tag>{activeSource.badge}</Tag>
            {activeSource.ocrUsed && <Tag>OCR</Tag>}
            {activeSource.engine && <Tag>{activeSource.engine}</Tag>}
            {activeSource.page !== null && activeSource.page !== undefined && (
              <Tag>Page {activeSource.page}</Tag>
            )}
          </div>
          <p className="mt-1.5 text-small text-muted">
            {activeSource.subtitle}
            {activeSource.size ? ` · ${formatBytes(activeSource.size)}` : ''}
          </p>
        </div>

        {activeSource.url && (
          <div className="flex items-center justify-between gap-2 rounded-bench border border-line bg-raised px-3 py-2">
            <span className="truncate font-mono text-caption text-muted" title={activeSource.url}>
              {activeSource.url}
            </span>
            <a
              href={activeSource.url}
              target="_blank"
              rel="noreferrer"
              className="inspector-action inline-flex shrink-0 items-center gap-1 text-small text-ink underline decoration-line-strong underline-offset-2 hover:decoration-ink"
            >
              Open
              <ExternalLink className="size-3" />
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
          <div className="rounded-bench border border-line bg-raised p-3">
            <p className="label">Attachment status</p>
            <p className="mt-1.5 text-small leading-5 text-muted">
              {activeSource.status || 'Attached to conversation turn.'}
            </p>
          </div>
        )}

        <div className="rounded-bench border border-line bg-raised p-3">
          <p className="label">Provenance</p>
          <p className="mt-1.5 font-mono text-caption leading-5 text-muted">
            {turnLabel} · {activeSource.badge}
            {activeSource.status ? ` · ${activeSource.status}` : ''}
          </p>
        </div>
      </div>
    );
  }

  if (!turn) {
    return (
      <div className="inspector-empty">
        <BookOpen aria-hidden="true" className="size-5 text-muted" />
        <h3 className="mt-3 text-body font-semibold">No sources yet</h3>
        <p className="mt-1 text-small text-muted">Attachments and sources used in this chat appear here.</p>
      </div>
    );
  }

  const sources = turn.sources || [];

  return (
    <div className="inspector-section-stack">
      <div className="inspector-section-heading">
        <h3>{turn.isStaged ? 'Staged attachments' : `${turnLabel} sources`}</h3>
        <p>{turn.isStaged ? 'Attachments for your next message.' : 'Attachments and references used in this turn.'}</p>
      </div>

      {sources.length === 0 ? (
        <p className="inspector-inline-empty">No sources referenced in this turn.</p>
      ) : (
        <div className="inspector-flow-list">
          {sources.map((source, idx) => {
            const metaLine = [
              source.subtitle,
              source.size ? formatBytes(source.size) : null,
              source.engine || null
            ]
              .filter(Boolean)
              .join(' · ');

            return (
              <button
                type="button"
                key={source.id || `${source.kind}-${idx}`}
                className="inspector-flow-item"
                onClick={() => setActiveSource(source as unknown as Record<string, unknown>)}
                title={metaLine ? `${source.title} · ${metaLine}` : source.title}
              >
                <div className="min-w-0 flex-1 text-left">
                  <div className="break-words text-small font-medium text-ink">{source.title}</div>
                  <div className="text-caption text-muted">
                    {[source.badge, source.ocrUsed ? 'OCR' : '', metaLine].filter(Boolean).join(' · ')}
                  </div>
                </div>
                <ChevronRight className="size-3.5 shrink-0 text-note" aria-hidden="true" />
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
};
