import { lazy, Suspense, useEffect, useMemo, useRef } from 'react';
import { ArrowUpRight } from 'lucide-react';
import { ErrorBoundary } from '../ui/ErrorBoundary';
import { PlainButton } from '../ui/ListRow';
import { useUIStore } from '../../store/useUIStore';
import type { GenUIArtifact } from './ArtifactSandbox';

const OpenUIBlock = lazy(() => import('./OpenUIBlock'));
const SvgBlock = lazy(() => import('./SvgBlock'));
const WidgetBlock = lazy(() => import('./widget/WidgetBlock'));
const ArtifactSandbox = lazy(() => import('./ArtifactSandbox'));

export interface GenUIInlineBlock {
  id: string;
  tier?: 'openui' | 'svg' | 'widget' | string;
  title?: string;
  code: string;
  streaming?: boolean;
}

export interface GenUIToolCall {
  name?: string;
  status?: string;
  result?: {
    ok?: boolean;
    streaming?: boolean;
    ui_block?: Omit<GenUIInlineBlock, 'streaming'>;
    artifact?: GenUIArtifact;
  };
}

export interface GenUIRendererProps {
  tools?: GenUIToolCall[];
  isStreaming?: boolean;
}

function extractGenUIItems(tools: GenUIToolCall[] = []): {
  inlineBlocks: GenUIInlineBlock[];
  artifacts: GenUIArtifact[];
} {
  const inlineBlocks: GenUIInlineBlock[] = [];
  const artifacts: GenUIArtifact[] = [];
  for (const tool of tools || []) {
    if (!tool || tool.status === 'failed' || tool.status === 'error') continue;
    const result = tool.result;
    if (!result || !result.ok) continue;
    if (tool.name === 'render_inline_ui' && result.ui_block) {
      inlineBlocks.push({
        ...result.ui_block,
        streaming: Boolean(result.streaming)
      });
    } else if (tool.name === 'manage_artifact' && result.artifact) {
      artifacts.push(result.artifact);
    }
  }
  return { inlineBlocks, artifacts };
}

export function GenUIRenderer({ tools = [], isStreaming = false }: GenUIRendererProps) {
  const openArtifact = useUIStore((state) => state.openArtifact) as unknown as (artifact: GenUIArtifact) => void;
  const autoOpenedRef = useRef<Set<string>>(new Set());

  const { inlineBlocks, artifacts } = useMemo(() => extractGenUIItems(tools), [tools]);

  // Auto-open newly created/updated drawer artifacts in the split-pane drawer during an active turn.
  // Inline artifacts (`display === 'inline'`) render directly inside the chat thread instead.
  useEffect(() => {
    if (!isStreaming || artifacts.length === 0) return;
    const latest = artifacts[artifacts.length - 1];
    if (latest.display === 'inline') return;
    const key = `${latest.id}:v${latest.version}`;
    if (autoOpenedRef.current.has(key)) return;
    autoOpenedRef.current.add(key);
    openArtifact(latest);
  }, [artifacts, isStreaming, openArtifact]);

  if (inlineBlocks.length === 0 && artifacts.length === 0) return null;

  return (
    <div className="my-3 grid min-w-0 gap-3">
      {inlineBlocks.map((block) => (
        <ErrorBoundary
          key={block.id}
          resetKey={`${block.id}:${block.code?.length}`}
          fallback={
            <div className="rounded-surface border border-line bg-panel p-3 text-small text-muted">
              Could not render "{block.title}".
            </div>
          }
        >
          <Suspense
            fallback={
              <div role="status" className="py-2 text-small text-muted">
                Loading {block.title || 'visual'}…
              </div>
            }
          >
            {block.tier === 'svg' ? (
              <SvgBlock code={block.code} title={block.title} streaming={Boolean(block.streaming)} />
            ) : block.tier === 'widget' ? (
              <WidgetBlock code={block.code} title={block.title} isStreaming={Boolean(block.streaming) || isStreaming} />
            ) : (
              <OpenUIBlock code={block.code} title={block.title} isStreaming={isStreaming} />
            )}
          </Suspense>
        </ErrorBoundary>
      ))}

      {artifacts.map((artifact) =>
        artifact.display === 'inline' && artifact.tier === 'html' ? (
          <ErrorBoundary
            key={`${artifact.id}-v${artifact.version}`}
            resetKey={`${artifact.id}-v${artifact.version}`}
            fallback={
              <div className="rounded-surface border border-line bg-panel p-3 text-small text-muted">
                Could not render "{artifact.title}".
              </div>
            }
          >
            <Suspense
              fallback={
                <div role="status" className="py-2 text-small text-muted">
                  Loading {artifact.title || 'simulation'}…
                </div>
              }
            >
              <ArtifactSandbox artifact={artifact} inline onExpand={() => openArtifact(artifact)} />
            </Suspense>
          </ErrorBoundary>
        ) : (
          <PlainButton
            key={`${artifact.id}-v${artifact.version}`}
            onClick={() => openArtifact(artifact)}
            className="flex items-center gap-3 rounded-surface border border-line bg-panel px-4 py-3 text-left transition-colors hover:border-accent/60 hover:bg-hover/60"
          >
            <span className="min-w-0 flex-1">
              <span className="block truncate text-small font-semibold text-ink">{artifact.title}</span>
              <span className="block font-mono text-caption text-muted">
                {(artifact.tier || 'artifact').toUpperCase()} ARTIFACT · v{artifact.version || 1} · Click to open
              </span>
            </span>
            <ArrowUpRight className="size-4 shrink-0 text-muted" />
          </PlainButton>
        )
      )}
    </div>
  );
}
