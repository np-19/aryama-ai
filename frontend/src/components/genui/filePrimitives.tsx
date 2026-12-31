import React, { useMemo, useState } from 'react';
import {
  Archive,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  Eye,
  EyeOff,
  FileCode2,
  Folder,
  FolderOpen,
  PanelLeft,
  Search,
  WrapText
} from 'lucide-react';
import { Button } from '../ui/Button';
import { Highlighted } from '../ui/Highlighted';
import { GenUIBadge, GenUITable } from './primitives';
import { GenUITreeView } from './richPrimitives';
import { sanitizeSvg } from './SvgBlock';
import { buildZipBlob, triggerBlobDownload } from './fileArchive';
import {
  type WorkspaceFile,
  getExt,
  inferLang,
  isPreviewable,
  parseCsv,
  MarkdownPreview
} from './filePreview';
import { type ExplorerNode, buildExplorerTree } from './FolderTree';

export { buildZipBlob } from './fileArchive';
export { type WorkspaceFile } from './filePreview';
export { type FolderTreeInput, type GenUIFolderTreeProps, GenUIFolderTree } from './FolderTree';

// ---------------------------------------------------------------------------
// GenUIFileWorkspace (Explorer with Files + Search, NO tabs, Preview + ZIP)
// ---------------------------------------------------------------------------

export interface GenUIFileWorkspaceProps {
  files: Array<WorkspaceFile | { path: string; content: string; language?: string; size?: string }>;
  title?: string;
  defaultFile?: string;
}

export function GenUIFileWorkspace({ files: rawFiles, title, defaultFile }: GenUIFileWorkspaceProps) {
  const files = useMemo<WorkspaceFile[]>(
    () =>
      (rawFiles ?? []).map((f) => ({
        path: String(f.path || 'untitled.txt').replace(/^\/+/, ''),
        content: String(f.content ?? ''),
        lang: (f as WorkspaceFile).lang ?? (f as { language?: string }).language,
        size: f.size,
      })),
    [rawFiles],
  );

  const [activePath, setActivePath] = useState<string>(() => {
    if (defaultFile && files.some((f) => f.path === defaultFile)) return defaultFile;
    return files[0]?.path ?? '';
  });
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [sidebarTab, setSidebarTab] = useState<'files' | 'search'>('files');
  const [searchQuery, setSearchQuery] = useState('');
  const [collapsedFolders, setCollapsedFolders] = useState<Record<string, boolean>>({});
  const [viewMode, setViewMode] = useState<'preview' | 'raw'>('preview');
  const [wrap, setWrap] = useState(false);
  const [selectedLine, setSelectedLine] = useState<number | null>(null);
  const [revealSecrets, setRevealSecrets] = useState(false);
  const [copied, setCopied] = useState(false);

  const activeFile = useMemo(
    () => files.find((f) => f.path === activePath) ?? files[0] ?? null,
    [files, activePath],
  );

  const tree = useMemo(
    () => buildExplorerTree(files.map((f) => ({ path: f.path, size: f.size, kind: 'file' }))),
    [files],
  );

  const searchHits = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return [];
    const hits: Array<{ path: string; line: number; text: string }> = [];
    for (const f of files) {
      const lines = f.content.split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        if (lines[i].toLowerCase().includes(q)) {
          hits.push({ path: f.path, line: i + 1, text: lines[i].trim() });
          if (hits.length >= 60) return hits;
        }
      }
    }
    return hits;
  }, [files, searchQuery]);

  if (files.length === 0 || !activeFile) {
    return (
      <div className="genui-stage p-4 text-small text-muted">
        No files in workspace.
      </div>
    );
  }

  const canPreview = isPreviewable(activeFile.path);
  const effectiveMode = canPreview ? viewMode : 'raw';
  const lines = activeFile.content.split(/\r?\n/);
  const lang = inferLang(activeFile);
  const segments = activeFile.path.split('/');
  const zipFilename = `${(title || 'workspace').toLowerCase().replace(/[^a-z0-9-_]+/g, '-')}.zip`;

  const selectFile = (path: string, line?: number) => {
    setActivePath(path);
    setSelectedLine(line ?? null);
  };

  const toggleFolder = (path: string) => {
    setCollapsedFolders((prev) => ({ ...prev, [path]: !prev[path] }));
  };

  const copyActiveFile = async () => {
    try {
      await navigator.clipboard?.writeText(activeFile.content);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard may be unavailable in test environments
    }
  };

  const downloadActiveFile = () => {
    const name = activeFile.path.split('/').pop() || 'file.txt';
    triggerBlobDownload(new Blob([activeFile.content], { type: 'text/plain;charset=utf-8' }), name);
  };

  const downloadZip = () => {
    const blob = buildZipBlob(files.map((f) => ({ path: f.path, content: f.content })));
    triggerBlobDownload(blob, zipFilename);
  };

  const renderTree = (nodes: ExplorerNode[], depth = 0): React.ReactNode =>
    nodes.map((node) => {
      if (node.kind === 'folder') {
        const isCollapsed = Boolean(collapsedFolders[node.path]);
        return (
          <div key={node.path}>
            <button
              type="button"
              onClick={() => toggleFolder(node.path)}
              style={{ paddingLeft: `${8 + depth * 12}px` }}
              className="flex w-full items-center gap-1.5 rounded px-2 py-1 text-left text-caption text-ink-soft hover:bg-panel hover:text-ink"
            >
              {isCollapsed ? <ChevronRight className="h-3.5 w-3.5 shrink-0" /> : <ChevronDown className="h-3.5 w-3.5 shrink-0" />}
              {isCollapsed ? (
                <Folder className="h-3.5 w-3.5 shrink-0 text-amber-500" />
              ) : (
                <FolderOpen className="h-3.5 w-3.5 shrink-0 text-amber-500" />
              )}
              <span className="truncate font-medium">{node.name}</span>
            </button>
            {!isCollapsed && <div>{renderTree(node.children, depth + 1)}</div>}
          </div>
        );
      }
      const isActive = node.path === activeFile.path;
      return (
        <button
          key={node.path}
          type="button"
          onClick={() => selectFile(node.path)}
          style={{ paddingLeft: `${22 + depth * 12}px` }}
          className={`flex w-full items-center gap-1.5 rounded px-2 py-1 text-left text-caption transition-colors ${
            isActive
              ? 'bg-accent/15 font-medium text-ink'
              : 'text-ink-soft hover:bg-panel hover:text-ink'
          }`}
        >
          <FileCode2 className="h-3.5 w-3.5 shrink-0 text-muted" />
          <span className="truncate">{node.name}</span>
        </button>
      );
    });

  const renderPreview = () => {
    const ext = getExt(activeFile.path);
    if (ext === '.csv') {
      const { headers, rows } = parseCsv(activeFile.content);
      return (
        <div className="p-3">
          <GenUITable headers={headers} rows={rows} />
        </div>
      );
    }
    if (ext === '.json') {
      try {
        const parsed = JSON.parse(activeFile.content);
        return (
          <div className="p-3">
            <GenUITreeView data={parsed} />
          </div>
        );
      } catch (err) {
        return (
          <div className="p-4 text-small text-danger">
            Invalid JSON: {err instanceof Error ? err.message : String(err)}
          </div>
        );
      }
    }
    if (ext === '.svg') {
      const safe = sanitizeSvg(activeFile.content, false, false);
      if (!safe) {
        return <div className="p-4 text-small text-danger">Unable to preview SVG.</div>;
      }
      return (
        <div
          className="flex min-h-[200px] items-center justify-center bg-surface-secondary/30 p-6"
          dangerouslySetInnerHTML={{ __html: safe.markup }}
        />
      );
    }
    if (ext === '.env') {
      const envRows = activeFile.content
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l && !l.startsWith('#'))
        .map((l) => {
          const eq = l.indexOf('=');
          if (eq === -1) return { key: l, val: '' };
          return { key: l.slice(0, eq).trim(), val: l.slice(eq + 1).trim() };
        });
      return (
        <div className="p-3">
          <div className="mb-2 flex items-center justify-between">
            <span className="text-caption font-medium text-muted">Environment variables ({envRows.length})</span>
            <Button
              variant="ghost"
              size="mini"
              onClick={() => setRevealSecrets((v) => !v)}
              aria-label={revealSecrets ? 'Mask secrets' : 'Reveal secrets'}
            >
              {revealSecrets ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
              {revealSecrets ? 'Mask' : 'Reveal'}
            </Button>
          </div>
          <div className="overflow-hidden rounded-lg border border-line">
            <table className="w-full text-left font-mono text-caption">
              <tbody>
                {envRows.map((row, idx) => (
                  <tr key={idx} className="border-b border-line/60 last:border-b-0">
                    <td className="bg-surface-secondary/40 px-3 py-1.5 font-semibold text-ink">{row.key}</td>
                    <td className="px-3 py-1.5 text-ink-soft">
                      {revealSecrets ? row.val : '•'.repeat(Math.min(14, Math.max(6, row.val.length)))}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      );
    }
    return <MarkdownPreview content={activeFile.content} />;
  };

  return (
    <div className="genui-stage overflow-hidden">
      {/* Top Workspace Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line bg-surface-secondary/60 px-3 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <Button
            variant="ghost"
            size="mini"
            onClick={() => setSidebarOpen((v) => !v)}
            aria-label="Toggle explorer"
          >
            <PanelLeft className="h-3.5 w-3.5" />
          </Button>
          <span className="truncate text-small font-semibold text-ink">{title || 'Workspace'}</span>
          <GenUIBadge label={`${files.length} files`} tone="neutral" />
        </div>
        <div className="flex items-center gap-1.5">
          <Button
            variant="secondary"
            size="mini"
            onClick={downloadZip}
            aria-label="Download .zip"
          >
            <Archive className="h-3.5 w-3.5" />
            Download .zip
          </Button>
        </div>
      </div>

      {/* Main Body: Explorer Sidebar + Single Active File Pane (NO tabs) */}
      <div className="flex min-h-[280px] flex-col md:flex-row">
        {sidebarOpen && (
          <aside className="w-full shrink-0 border-b border-line bg-surface-secondary/25 md:w-60 md:border-r md:border-b-0">
            <div className="flex gap-1 border-b border-line/70 p-1">
              <button
                type="button"
                onClick={() => setSidebarTab('files')}
                className={`flex-1 rounded px-2 py-1 text-caption font-medium transition-colors ${
                  sidebarTab === 'files'
                    ? 'bg-panel text-ink'
                    : 'text-muted hover:text-ink'
                }`}
              >
                Files
              </button>
              <button
                type="button"
                onClick={() => setSidebarTab('search')}
                className={`flex-1 rounded px-2 py-1 text-caption font-medium transition-colors ${
                  sidebarTab === 'search'
                    ? 'bg-panel text-ink'
                    : 'text-muted hover:text-ink'
                }`}
              >
                Search
              </button>
            </div>

            {sidebarTab === 'files' ? (
              <div className="max-h-[340px] overflow-y-auto p-1.5">{renderTree(tree)}</div>
            ) : (
              <div className="p-2">
                <div className="relative mb-2">
                  <Search className="pointer-events-none absolute top-2 left-2.5 h-3.5 w-3.5 text-muted" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Grep in files…"
                    aria-label="Search in files"
                    className="w-full rounded-md border border-line bg-panel py-1 pr-2 pl-7 text-caption text-ink placeholder:text-muted focus:border-accent focus:outline-none"
                  />
                </div>
                <div className="max-h-[280px] space-y-1 overflow-y-auto">
                  {!searchQuery.trim() ? (
                    <div className="px-1 py-2 text-caption text-muted">Type to search across {files.length} files.</div>
                  ) : searchHits.length === 0 ? (
                    <div className="px-1 py-2 text-caption text-muted">No matches found.</div>
                  ) : (
                    searchHits.map((hit, idx) => (
                      <button
                        key={`${hit.path}:${hit.line}:${idx}`}
                        type="button"
                        onClick={() => selectFile(hit.path, hit.line)}
                        className="w-full rounded px-2 py-1 text-left hover:bg-panel"
                      >
                        <div className="flex items-center justify-between gap-2 text-caption font-medium text-ink">
                          <span className="truncate">{hit.path}</span>
                          <span className="shrink-0 font-mono text-muted">:{hit.line}</span>
                        </div>
                        <div className="truncate font-mono text-caption text-muted">{hit.text}</div>
                      </button>
                    ))
                  )}
                </div>
              </div>
            )}
          </aside>
        )}

        {/* Active File Pane (Breadcrumb + Actions + Content, NO tabs) */}
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line/80 bg-panel px-3 py-1.5">
            <div className="flex min-w-0 items-center gap-1 text-caption text-muted">
              {segments.map((seg, idx) => (
                <React.Fragment key={idx}>
                  {idx > 0 && <span className="text-muted/60">›</span>}
                  <span className={idx === segments.length - 1 ? 'truncate font-medium text-ink' : 'truncate'}>
                    {seg}
                  </span>
                </React.Fragment>
              ))}
              <span className="ml-2 shrink-0 font-mono text-caption text-muted">
                {lines.length} lines
              </span>
            </div>
            <div className="flex items-center gap-1">
              {canPreview && (
                <div className="mr-1 inline-flex rounded-md border border-line bg-surface-secondary/50 p-0.5">
                  <button
                    type="button"
                    onClick={() => setViewMode('preview')}
                    className={`rounded px-2 py-0.5 text-caption font-medium ${
                      effectiveMode === 'preview' ? 'bg-panel text-ink' : 'text-muted hover:text-ink'
                    }`}
                  >
                    Preview
                  </button>
                  <button
                    type="button"
                    onClick={() => setViewMode('raw')}
                    className={`rounded px-2 py-0.5 text-caption font-medium ${
                      effectiveMode === 'raw' ? 'bg-panel text-ink' : 'text-muted hover:text-ink'
                    }`}
                  >
                    Raw
                  </button>
                </div>
              )}
              {effectiveMode === 'raw' && (
                <Button
                  variant={wrap ? 'secondary' : 'ghost'}
                  size="mini"
                  onClick={() => setWrap((w) => !w)}
                  aria-label="Toggle word wrap"
                >
                  <WrapText className="h-3.5 w-3.5" />
                </Button>
              )}
              <Button variant="ghost" size="mini" onClick={copyActiveFile} aria-label="Copy file">
                {copied ? <Check className="h-3.5 w-3.5 text-success" /> : <Copy className="h-3.5 w-3.5" />}
              </Button>
              <Button variant="ghost" size="mini" onClick={downloadActiveFile} aria-label="Download file">
                <Download className="h-3.5 w-3.5" />
              </Button>
            </div>
          </div>

          <div className="max-h-[380px] flex-1 overflow-auto">
            {effectiveMode === 'preview' ? (
              renderPreview()
            ) : (
              <div className="py-2 font-mono text-[calc(12px*var(--fs))]">
                {lines.map((lineText, idx) => {
                  const lineNo = idx + 1;
                  const isSel = selectedLine === lineNo;
                  return (
                    <div
                      key={lineNo}
                      onClick={() => setSelectedLine(isSel ? null : lineNo)}
                      className={`flex cursor-pointer px-3 leading-5 ${
                        isSel ? 'bg-accent/15' : 'hover:bg-surface-secondary/40'
                      }`}
                    >
                      <span className="w-9 shrink-0 select-none pr-3 text-right text-caption tabular-nums text-muted">
                        {lineNo}
                      </span>
                      <span className={wrap ? 'min-w-0 flex-1 whitespace-pre-wrap break-words' : 'min-w-0 flex-1 whitespace-pre'}>
                        <Highlighted code={lineText || ' '} lang={lang} />
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
