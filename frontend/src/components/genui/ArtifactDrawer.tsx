import { lazy, Suspense, useEffect, useMemo, useState } from 'react';
import { Check, CodeXml, Copy, Download, Eye, X } from 'lucide-react';
import { toast } from 'sonner';
import { useUIStore } from '../../store/useUIStore';
import { useChatStore } from '../../store/useChatStore';
import { useIsMobile } from '../../hooks/useIsMobile';
import { INSPECTOR_OVERLAY_QUERY } from '../../lib/constants';
import { Button } from '../ui/Button';
import { IconButton } from '../ui/IconButton';
import { DockedPanel } from '../ui/DockedPanel';
import { Modal } from '../ui/Modal';
import { Select } from '../ui/Select';
import { CodeBlock } from '../chat/renderer/CodeBlock';
import { ChatRenderer as Markdown } from '../chat/renderer/ChatRenderer';
import type { GenUIArtifact } from './ArtifactSandbox';

const ArtifactSandbox = lazy(() => import('./ArtifactSandbox'));
const SvgBlock = lazy(() => import('./SvgBlock'));

interface ArtifactToolEntry {
  name?: string;
  result?: {
    artifact?: GenUIArtifact;
  };
}

interface SessionMessage {
  tools?: ArtifactToolEntry[];
}

export interface ArtifactDrawerProps {
  sessionQuery?: {
    data?: {
      messages?: SessionMessage[];
    };
  } | null;
}

function collectVersions(
  artifactId: string | undefined,
  messages: SessionMessage[] = [],
  currentTools: ArtifactToolEntry[] = []
): GenUIArtifact[] {
  if (!artifactId) return [];
  const versions: GenUIArtifact[] = [];
  const pushFromTools = (tools?: ArtifactToolEntry[]) => {
    for (const tool of tools || []) {
      if (tool?.name !== 'manage_artifact') continue;
      const art = tool?.result?.artifact;
      if (art && art.id === artifactId) {
        versions.push(art);
      }
    }
  };
  for (const msg of messages) pushFromTools(msg?.tools);
  pushFromTools(currentTools);
  return versions;
}

function downloadArtifact(artifact: GenUIArtifact | null): void {
  if (!artifact) return;
  const ext = artifact.tier === 'svg' ? 'svg' : artifact.tier === 'markdown' ? 'md' : 'html';
  const mime =
    artifact.tier === 'svg'
      ? 'image/svg+xml'
      : artifact.tier === 'markdown'
        ? 'text/markdown'
        : 'text/html';
  const blob = new Blob([artifact.content || ''], { type: `${mime};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `${(artifact.title || 'artifact').toLowerCase().replace(/[^a-z0-9]+/g, '-')}.${ext}`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

export const ArtifactDrawer = ({ sessionQuery }: ArtifactDrawerProps) => {
  const activeArtifact = useUIStore((state) => state.activeArtifact) as GenUIArtifact | null;
  const closeArtifact = useUIStore((state) => state.closeArtifact) as () => void;
  const currentTools = useChatStore((state) => state.currentTools) as ArtifactToolEntry[];
  const isOverlay = useIsMobile(INSPECTOR_OVERLAY_QUERY);

  const [mode, setMode] = useState<'preview' | 'code'>('preview');
  const [selectedVersion, setSelectedVersion] = useState<number | null>(null);
  const [copied, setCopied] = useState(false);

  const versions = useMemo(
    () => collectVersions(activeArtifact?.id, sessionQuery?.data?.messages, currentTools),
    [activeArtifact?.id, sessionQuery?.data?.messages, currentTools]
  );

  useEffect(() => {
    setSelectedVersion(null);
    setMode('preview');
  }, [activeArtifact?.id, activeArtifact?.version]);

  const artifact = useMemo<GenUIArtifact | null>(() => {
    if (!activeArtifact) return null;
    if (selectedVersion != null) {
      const found = versions.find((v) => v.version === selectedVersion);
      if (found) return found;
    }
    return versions.length > 0 ? versions[versions.length - 1] : activeArtifact;
  }, [activeArtifact, versions, selectedVersion]);

  const handleCopy = async () => {
    if (!artifact?.content) return;
    try {
      await navigator.clipboard.writeText(artifact.content);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      toast.error('Could not copy artifact code.');
    }
  };

  const body = artifact ? (
    <div className="artifact-workbench">
      <header className="artifact-workbench-header">
        <div className="min-w-0">
          <h2>{artifact.title || 'Artifact'}</h2>
          <div className="mt-1 flex flex-wrap items-center gap-2 text-caption text-muted">
            <span>{(artifact.tier ?? 'html').toUpperCase()}</span>
            {versions.length > 1 ? (
              <Select
                aria-label="Artifact version"
                size="sm"
                value={String(artifact.version)}
                onChange={(val) => setSelectedVersion(Number(val))}
                className="artifact-version"
                options={versions.map((v) => ({
                  value: String(v.version),
                  label: `v${v.version}`,
                }))}
              />
            ) : (
              <span>v{artifact.version || 1}</span>
            )}
          </div>
        </div>
        <IconButton size="lg" label="Close artifact" onClick={closeArtifact}>
          <X />
        </IconButton>
      </header>
      <div className="artifact-workbench-toolbar">
        <div className="genui-toggle-strip" role="group" aria-label="Artifact display">
          <Button
            variant="ghost"
            aria-pressed={mode === 'preview'}
            onClick={() => setMode('preview')}
          >
            <Eye className="size-3.5" />
            Preview
          </Button>
          <Button
            variant="ghost"
            aria-pressed={mode === 'code'}
            onClick={() => setMode('code')}
          >
            <CodeXml className="size-3.5" />
            Code
          </Button>
        </div>
      </div>

      <div className="artifact-workbench-content">
        {mode === 'code' ? (
          <div className="p-3">
            <CodeBlock language={artifact.tier === 'markdown' ? 'markdown' : artifact.tier}>
              {artifact.content}
            </CodeBlock>
          </div>
        ) : artifact.tier === 'html' ? (
          <Suspense fallback={<div className="p-4 text-small text-muted">Loading sandbox…</div>}>
            <ArtifactSandbox artifact={artifact} />
          </Suspense>
        ) : artifact.tier === 'svg' ? (
          <div className="p-4">
            <Suspense fallback={<div className="p-4 text-small text-muted">Loading SVG…</div>}>
              <SvgBlock code={artifact.content} title={artifact.title} />
            </Suspense>
          </div>
        ) : (
          <div className="p-5">
            <Markdown>{artifact.content}</Markdown>
          </div>
        )}
      </div>
      <footer className="artifact-workbench-footer" aria-label="Artifact actions">
        <Button variant="ghost" onClick={handleCopy}>
          {copied ? <Check /> : <Copy />}
          {copied ? 'Copied' : 'Copy source'}
        </Button>
        <Button variant="outline" onClick={() => downloadArtifact(artifact)}>
          <Download />
          Download artifact
        </Button>
      </footer>
    </div>
  ) : null;

  if (isOverlay) {
    return (
      <Modal
        open={Boolean(artifact)}
        onClose={closeArtifact}
        align="fullscreen"
        ariaLabel={artifact?.title || 'Artifact'}
        className="flex flex-col"
      >
        {body}
      </Modal>
    );
  }

  return (
    <DockedPanel
      open={Boolean(artifact)}
      label={artifact?.title || 'Artifact workspace'}
      className="artifact-workbench-dock"
    >
      {body}
    </DockedPanel>
  );
};
