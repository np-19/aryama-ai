import { lazy, Suspense } from 'react';
import { useParams } from 'react-router';
import { ArrowLeft, Download, Eye } from 'lucide-react';
import { Button } from '../ui/Button';
import { useChatStore } from '../../store/useChatStore';
import { useUIStore } from '../../store/useUIStore';
import { useSessionDetail } from '../../hooks/useSessions';
import { formatDuration } from '../../lib/format';
import { buildInspectorTimeline } from '../../lib/inspector';
import { Tag } from '../ui/Tag';
import { CopyTextBlock, StatusBadge, StatusDot, TimelineRow, TurnTimeline } from './TurnTimeline';

const MessageContent = lazy(() =>
  import('../../render/MessageContent').then((module) => ({ default: module.MessageContent }))
);

export const ArtifactsPanel = () => {
  const { sessionId } = useParams();
  const sessionQuery = useSessionDetail(sessionId);
  const currentTools = useChatStore((state) => state.currentTools);
  const currentImages = useChatStore((state) => state.currentImages);
  const streamingContent = useChatStore((state) => state.streamingContent);
  const isStreaming = useChatStore((state) => state.isStreaming);
  const activePrompt = useChatStore((state) => state.activePrompt);
  const activeAttachments = useChatStore((state) => state.activeAttachments);

  const activeArtifact = useUIStore((state) => state.activeArtifact);
  const setActiveArtifact = useUIStore((state) => state.setActiveArtifact);
  const clearActiveArtifact = useUIStore((state) => state.clearActiveArtifact);
  const setLightboxUrl = useUIStore((state) => state.setLightboxUrl);

  if (activeArtifact) {
    return (
      <div className="space-y-4 p-3">
        <Button
          variant="ghost"
          size="sm"
          className="-ml-1"
          onClick={clearActiveArtifact}
        >
          <ArrowLeft className="size-3.5" />
          All artifacts
        </Button>

        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <Tag tone="raised">{activeArtifact.badge}</Tag>
              <Tag>Turn {String(activeArtifact.turnNumber || 1).padStart(2, '0')}</Tag>
            </div>
            <h3 className="mt-1.5 font-mono text-body font-semibold tracking-[-0.01em] text-ink">
              {activeArtifact.title}
            </h3>
            <p className="mt-0.5 text-small text-muted">
              {activeArtifact.subtitle}
            </p>
          </div>
          {activeArtifact.kind === 'code_output' && (
            <div className="flex flex-col items-end gap-1.5">
              <StatusBadge status={activeArtifact.status} />
              {activeArtifact.duration_ms !== null && activeArtifact.duration_ms !== undefined && (
                <span className="meta text-caption">
                  {formatDuration(activeArtifact.duration_ms)}
                </span>
              )}
            </div>
          )}
        </div>

        {activeArtifact.kind === 'image' ? (
          <div className="space-y-2.5">
            <div
              className="group relative aspect-[4/3] cursor-zoom-in overflow-hidden border border-line bg-raised"
              onClick={() => setLightboxUrl(activeArtifact.url)}
            >
              <img
                src={activeArtifact.url}
                alt={activeArtifact.title}
                className="h-full w-full object-contain"
              />
              <div className="absolute inset-0 flex items-center justify-center bg-scrim opacity-0 transition-opacity group-hover:opacity-100">
                <span className="flex items-center gap-1.5 border border-line bg-panel px-2.5 py-1 font-mono text-caption uppercase tracking-[0.1em] text-ink">
                  <Eye className="size-3.5" />
                  Expand
                </span>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={() => setLightboxUrl(activeArtifact.url)}
              >
                <Eye className="size-3.5" />
                Expand
              </Button>
              <a
                href={activeArtifact.url}
                download="generated-plot.png"
                target="_blank"
                rel="noreferrer"
                className="inline-flex h-8 items-center gap-1.5 rounded-bench border border-line bg-transparent px-2.5 font-medium text-small text-ink transition-colors hover:border-line-strong hover:bg-hover"
              >
                <Download className="size-3.5" />
                Download
              </a>
            </div>
          </div>
        ) : activeArtifact.kind === 'rich_block' ? (
          <div className="space-y-4">
            <div className="border border-line bg-canvas px-3 py-1">
              <Suspense
                fallback={
                  <p className="py-4 font-mono text-caption text-note">Loading preview…</p>
                }
              >
                <MessageContent content={activeArtifact.fenceContent} blockMode="expired" />
              </Suspense>
            </div>
            <CopyTextBlock
              label="Block source"
              value={activeArtifact.source}
              emptyText="No source captured"
            />
          </div>
        ) : (
          <div className="space-y-4">
            <CopyTextBlock
              label="Python Code"
              value={activeArtifact.code}
              emptyText="No code captured"
            />
            <CopyTextBlock
              label={activeArtifact.error ? 'Execution Output / Error' : 'Standard output'}
              value={activeArtifact.output || activeArtifact.error}
              emptyText="No output produced"
            />
          </div>
        )}
      </div>
    );
  }

  const { turns } = buildInspectorTimeline({
    messages: sessionQuery.data?.messages || [],
    isStreaming,
    activePrompt,
    streamingContent,
    currentTools,
    currentImages,
    activeAttachments
  });

  const visibleTurns = turns.filter(
    (turn) => turn.artifacts.length > 0 || turn.isLive
  );

  if (visibleTurns.length === 0) {
    return (
      <div className="p-5">
        <p className="label">No artifacts yet</p>
        <p className="mt-2 text-small leading-6 text-muted">
          Artifacts like charts, diagrams, mini-apps, comparison tables, matplotlib plots, and
          Python script execution outputs will appear here by turn as the agent works.
        </p>
        <div className="mt-5 border border-line bg-raised p-3">
          <p className="label">Supported outputs</p>
          <p className="mt-2 font-mono text-caption leading-6 text-muted">
            CHARTS · DIAGRAMS · MINI-APPS · DATA TABLES · PYTHON PLOTS
          </p>
        </div>
      </div>
    );
  }

  return (
    <TurnTimeline
      turns={visibleTurns}
      getItems={(turn) => turn.artifacts}
      unitSingular="artifact"
      unitPlural="artifacts"
      emptyTurnMessage="No artifacts produced in this turn yet"
      renderItem={(artifact, idx) => (
        <TimelineRow
          key={artifact.id || `${artifact.kind}-${idx}`}
          onClick={() => setActiveArtifact(artifact)}
          title={`Inspect ${artifact.title}`}
        >
          {artifact.kind === 'image' ? (
            <img
              src={artifact.url}
              alt=""
              className="size-5 shrink-0 border border-line bg-raised object-cover"
            />
          ) : (
            <StatusDot status={artifact.status} />
          )}
          <span className="truncate font-mono text-small font-medium text-ink">
            {artifact.title}
          </span>
          <Tag>{artifact.badge}</Tag>
          <span className="ml-auto shrink-0 pl-1 font-mono text-caption text-note">
            {artifact.kind === 'code_output' && artifact.duration_ms
              ? formatDuration(artifact.duration_ms)
              : ''}
          </span>
        </TimelineRow>
      )}
    />
  );
};
