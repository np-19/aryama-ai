import { useParams } from 'react-router';
import { ArrowLeft, Download, Eye, Sparkles } from 'lucide-react';
import { Button } from '../ui/Button';
import { useChatStore } from '../../store/useChatStore';
import { useUIStore } from '../../store/useUIStore';
import { useSessionDetail } from '../../hooks/useSessions';
import { cn } from '../../lib/cn';
import { formatDuration } from '../../lib/format';
import { buildInspectorTimeline } from '../../lib/inspector';
import { CopyTextBlock, StatusBadge, TurnTimeline } from './TurnTimeline';

export const ArtifactsPanel = () => {
  const { sessionId } = useParams();
  const sessionQuery = useSessionDetail(sessionId);
  const currentTools = useChatStore((state) => state.currentTools);
  const currentImages = useChatStore((state) => state.currentImages);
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
              <span className="border border-line-strong bg-raised px-1.5 py-0.5 font-mono text-caption uppercase tracking-[0.12em] text-ink">
                {activeArtifact.badge}
              </span>
              <span className="border border-line px-1 py-0.5 font-mono text-caption uppercase tracking-[0.1em] text-muted">
                Turn {String(activeArtifact.turnNumber || 1).padStart(2, '0')}
              </span>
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
              <div className="absolute inset-0 flex items-center justify-center bg-black/40 opacity-0 transition-opacity group-hover:opacity-100">
                <span className="flex items-center gap-1.5 border border-white/20 bg-black/60 px-2.5 py-1 text-small font-medium text-white">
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
        ) : (
          <div className="space-y-4">
            <CopyTextBlock
              label="Python Code"
              value={activeArtifact.code}
              emptyText="No code captured"
            />
            <CopyTextBlock
              label={activeArtifact.error ? 'Execution Output / Error' : 'Standard Output'}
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
          Artifacts like matplotlib plots, generated charts, and Python script execution outputs
          will appear here by turn as the agent works.
        </p>
        <div className="mt-5 border border-line bg-raised p-3">
          <p className="label">Supported outputs</p>
          <p className="mt-2 font-mono text-caption leading-6 text-muted">
            MATPLOTLIB PLOTS · DATA TABLES · PYTHON SANDBOX OUTPUTS
          </p>
        </div>
      </div>
    );
  }

  return (
    <TurnTimeline
      turns={visibleTurns}
      getItems={(turn) => turn.artifacts}
      icon={Sparkles}
      unitSingular="artifact"
      unitPlural="artifacts"
      latestCountSuffix="produced"
      emptyTurnMessage="No artifacts produced in this turn yet"
      renderItem={(artifact, idx, { compact }) => (
        <div
          key={artifact.id || `${artifact.kind}-${idx}`}
          className={cn(
            'group flex items-center justify-between gap-3 transition-colors hover:bg-hover',
            compact ? 'px-3 py-2' : 'px-3 py-2.5'
          )}
        >
          <div className={cn('flex min-w-0 flex-1 items-center', compact ? 'gap-2' : 'gap-2.5')}>
            {artifact.kind === 'image' ? (
              <button
                type="button"
                onClick={() => setActiveArtifact(artifact)}
                className={cn(
                  'shrink-0 overflow-hidden border border-line bg-raised',
                  compact ? 'size-7' : 'size-8'
                )}
                title="Inspect figure"
              >
                <img
                  src={artifact.url}
                  alt={artifact.title}
                  className="size-full object-cover"
                />
              </button>
            ) : (
              <StatusBadge status={artifact.status} />
            )}

            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <span
                  className={cn(
                    'truncate font-mono font-medium text-ink',
                    compact ? 'text-small' : 'text-small'
                  )}
                >
                  {artifact.title}
                </span>
                <span
                  className={cn(
                    'border border-line bg-raised px-1 font-mono uppercase tracking-[0.08em] text-muted',
                    compact ? 'text-caption' : 'text-caption'
                  )}
                >
                  {artifact.badge}
                </span>
              </div>
              <span
                className={cn(
                  'meta block truncate font-mono text-note',
                  compact ? 'text-caption' : 'text-caption'
                )}
              >
                {artifact.kind === 'code_output' && artifact.duration_ms
                  ? formatDuration(artifact.duration_ms)
                  : artifact.kind === 'code_output'
                    ? 'Python sandbox'
                    : 'Generated figure'}
              </span>
            </div>
          </div>

          <button
            type="button"
            onClick={() => setActiveArtifact(artifact)}
            className={cn(
              'shrink-0 border border-line py-0.5 font-mono text-caption uppercase tracking-[0.08em] text-muted transition-colors hover:border-ink hover:text-ink',
              compact ? 'px-1.5' : 'px-2'
            )}
          >
            Inspect
          </button>
        </div>
      )}
    />
  );
};
