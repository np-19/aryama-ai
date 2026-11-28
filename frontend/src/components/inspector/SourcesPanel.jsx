import { useParams } from 'react-router';
import { ArrowLeft, BookOpen, Brain, ExternalLink, FileText, Globe, Paperclip } from 'lucide-react';
import { Button } from '../ui/Button';
import { useChatStore } from '../../store/useChatStore';
import { useUIStore } from '../../store/useUIStore';
import { useSessionDetail } from '../../hooks/useSessions';
import { cn } from '../../lib/cn';
import { formatBytes } from '../../lib/format';
import { buildInspectorTimeline } from '../../lib/inspector';
import { CopyTextBlock, TurnTimeline } from './TurnTimeline';

const KIND_STYLES = {
  attachment: 'border-line-strong text-ink',
  rag: 'border-line-strong bg-raised text-ink',
  memory: 'border-line-strong bg-raised text-ink',
  web: 'border-line text-muted',
  article: 'border-line bg-raised text-muted'
};

const KindBadge = ({ badge, kind, compact = false }) => (
  <span
    className={cn(
      'inline-flex h-5 shrink-0 items-center border px-1.5 font-mono uppercase tracking-[0.12em]',
      compact ? 'text-caption' : 'text-caption',
      KIND_STYLES[kind] || KIND_STYLES.web
    )}
  >
    {badge}
  </span>
);

const SourceIcon = ({ kind }) => {
  if (kind === 'attachment') return <Paperclip className="size-3.5 text-muted" />;
  if (kind === 'rag') return <BookOpen className="size-3.5 text-muted" />;
  if (kind === 'memory') return <Brain className="size-3.5 text-muted" />;
  if (kind === 'article') return <FileText className="size-3.5 text-muted" />;
  return <Globe className="size-3.5 text-muted" />;
};

export const SourcesPanel = () => {
  const { sessionId } = useParams();
  const sessionQuery = useSessionDetail(sessionId);
  const currentTools = useChatStore((state) => state.currentTools);
  const currentImages = useChatStore((state) => state.currentImages);
  const isStreaming = useChatStore((state) => state.isStreaming);
  const activePrompt = useChatStore((state) => state.activePrompt);
  const activeAttachments = useChatStore((state) => state.activeAttachments);
  const attachments = useChatStore((state) => state.attachments);

  const activeSource = useUIStore((state) => state.activeSource);
  const setActiveSource = useUIStore((state) => state.setActiveSource);
  const clearActiveSource = useUIStore((state) => state.clearActiveSource);

  if (activeSource) {
    return (
      <div className="space-y-4 p-3">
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
              <KindBadge badge={activeSource.badge} kind={activeSource.kind} />
              {activeSource.engine && (
                <span className="border border-line bg-raised px-1 py-0.5 font-mono text-caption uppercase tracking-[0.1em] text-muted">
                  {activeSource.engine}
                </span>
              )}
              {activeSource.page !== null && activeSource.page !== undefined && (
                <span className="border border-line px-1 py-0.5 font-mono text-caption uppercase tracking-[0.1em] text-muted">
                  Page {activeSource.page}
                </span>
              )}
            </div>
            <h3 className="mt-1.5 break-words font-mono text-body font-semibold leading-snug tracking-[-0.01em] text-ink">
              {activeSource.title}
            </h3>
            <p className="mt-0.5 text-small text-muted">
              {activeSource.subtitle}
              {activeSource.size ? ` · ${formatBytes(activeSource.size)}` : ''}
            </p>
          </div>
          <span className="flex size-8 shrink-0 items-center justify-center border border-line bg-raised">
            <SourceIcon kind={activeSource.kind} />
          </span>
        </div>

        {activeSource.url && (
          <div className="flex items-center justify-between gap-2 border border-line bg-raised px-3 py-2">
            <span className="truncate font-mono text-caption text-muted" title={activeSource.url}>
              {activeSource.url}
            </span>
            <a
              href={activeSource.url}
              target="_blank"
              rel="noreferrer"
              className="inline-flex shrink-0 items-center gap-1 border border-line bg-panel px-2 py-0.5 font-mono text-caption uppercase tracking-[0.08em] text-ink transition-colors hover:border-ink"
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
          <div className="border border-line bg-raised p-3">
            <p className="label">Attachment Status</p>
            <p className="mt-1.5 text-small leading-5 text-muted">
              {activeSource.status || 'Attached to conversation turn.'}
            </p>
          </div>
        )}

        <div className="border border-line bg-raised p-3">
          <p className="label">Provenance</p>
          <p className="mt-1.5 font-mono text-caption leading-5 text-muted">
            Turn {String(activeSource.turnNumber || 1).padStart(2, '0')} · {activeSource.badge}
            {activeSource.status ? ` · ${activeSource.status}` : ''}
          </p>
        </div>
      </div>
    );
  }

  const { sourceTurns } = buildInspectorTimeline({
    messages: sessionQuery.data?.messages || [],
    isStreaming,
    activePrompt,
    currentTools,
    currentImages,
    activeAttachments,
    attachments
  });

  const visibleTurns = sourceTurns.filter(
    (turn) => turn.sources.length > 0 || (turn.isLive && !turn.isStaged)
  );

  if (visibleTurns.length === 0) {
    return (
      <div className="p-5">
        <p className="label">No sources or attachments</p>
        <p className="mt-2 text-small leading-6 text-muted">
          Attach a document or image to your message, or ask questions that trigger web,
          article reader, or knowledge base searches to see cited sources by turn here.
        </p>
        <div className="mt-5 border border-line bg-raised p-3">
          <p className="label">Supported sources</p>
          <p className="mt-2 font-mono text-caption leading-6 text-muted">
            ATTACH · RAG · WEB · READ
          </p>
        </div>
      </div>
    );
  }

  return (
    <TurnTimeline
      turns={visibleTurns}
      getItems={(turn) => turn.sources}
      icon={Globe}
      unitSingular="source"
      unitPlural="sources"
      latestCountSuffix="referenced"
      emptyTurnMessage="No sources referenced in this turn yet"
      renderItem={(source, idx, { compact }) => {
        const metaLine = [
          source.subtitle,
          source.size ? formatBytes(source.size) : null,
          source.engine || null
        ]
          .filter(Boolean)
          .join(' · ');

        return (
          <div
            key={source.id || `${source.kind}-${idx}`}
            className={cn(
              'group flex items-center justify-between gap-3 transition-colors hover:bg-hover',
              compact ? 'px-3 py-2' : 'px-3 py-2.5'
            )}
          >
            <div className={cn('flex min-w-0 flex-1 items-center', compact ? 'gap-2' : 'gap-2.5')}>
              <KindBadge badge={source.badge} kind={source.kind} compact={compact} />
              <div className="min-w-0 flex-1">
                <p
                  className={cn(
                    'truncate font-medium text-ink',
                    compact ? 'text-small' : 'text-small'
                  )}
                  title={source.title}
                >
                  {source.title}
                </p>
                {metaLine && (
                  <span
                    className={cn(
                      'meta block truncate font-mono text-note',
                      compact ? 'text-caption' : 'text-caption'
                    )}
                  >
                    {metaLine}
                  </span>
                )}
              </div>
            </div>
            <button
              type="button"
              onClick={() => setActiveSource(source)}
              className={cn(
                'shrink-0 border border-line py-0.5 font-mono text-caption uppercase tracking-[0.08em] text-muted transition-colors hover:border-ink hover:text-ink',
                compact ? 'px-1.5' : 'px-2'
              )}
            >
              Inspect
            </button>
          </div>
        );
      }}
    />
  );
};
