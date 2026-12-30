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
  File as FileIcon,
  FileCode2,
  Folder,
  FolderOpen,
  FolderTree,
  PanelLeft,
  Search,
  WrapText,
} from 'lucide-react';
import { Button } from '../ui/Button';
import { Highlighted } from '../ui/Highlighted';
import { GenUIBadge, GenUITable } from './primitives';
import { GenUITreeView } from './richPrimitives';
import { sanitizeSvg } from './SvgBlock';

// ---------------------------------------------------------------------------
// Pure-JS PKZIP (store mode) builder with CRC-32
// ---------------------------------------------------------------------------

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC32_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function sanitizeZipPath(rawPath: string, index: number): string {
  const cleaned = String(rawPath || '')
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .split('/')
    .filter((seg) => seg && seg !== '.' && seg !== '..')
    .join('/');
  return cleaned || `file-${index + 1}.txt`;
}

export function buildZipBlob(entries: Array<{ path: string; content: string }>): Blob {
  const encoder = new TextEncoder();
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;

  entries.forEach((entry, idx) => {
    const safePath = sanitizeZipPath(entry.path, idx);
    const nameBytes = encoder.encode(safePath);
    const dataBytes = encoder.encode(entry.content ?? '');
    const crc = crc32(dataBytes);
    const size = dataBytes.length;

    const localHeader = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(localHeader.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true); // UTF-8 flag
    lv.setUint16(8, 0, true); // Store (no compression)
    lv.setUint16(10, 0, true);
    lv.setUint16(12, 0x5421, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, size, true);
    lv.setUint32(22, size, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    localHeader.set(nameBytes, 30);

    localParts.push(localHeader, dataBytes);

    const centralHeader = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(centralHeader.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, 0, true);
    cv.setUint16(14, 0x5421, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, size, true);
    cv.setUint32(24, size, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    centralHeader.set(nameBytes, 46);

    centralParts.push(centralHeader);
    offset += localHeader.length + dataBytes.length;
  });

  let centralSize = 0;
  for (const part of centralParts) centralSize += part.length;

  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  return new Blob([...localParts, ...centralParts, eocd] as BlobPart[], {
    type: 'application/zip',
  });
}

function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ---------------------------------------------------------------------------
// File type helpers & lightweight previews
// ---------------------------------------------------------------------------

export interface WorkspaceFile {
  path: string;
  content: string;
  lang?: string;
  size?: string;
}

function getExt(path: string): string {
  const base = path.split('/').pop() ?? path;
  if (base.startsWith('.env')) return '.env';
  const dot = base.lastIndexOf('.');
  return dot >= 0 ? base.slice(dot).toLowerCase() : '';
}

function inferLang(file: WorkspaceFile): string {
  if (file.lang) return file.lang;
  const ext = getExt(file.path);
  const map: Record<string, string> = {
    '.ts': 'typescript',
    '.tsx': 'tsx',
    '.js': 'javascript',
    '.jsx': 'jsx',
    '.py': 'python',
    '.json': 'json',
    '.md': 'markdown',
    '.markdown': 'markdown',
    '.css': 'css',
    '.html': 'html',
    '.svg': 'xml',
    '.yml': 'yaml',
    '.yaml': 'yaml',
    '.sh': 'bash',
    '.sql': 'sql',
    '.rs': 'rust',
    '.go': 'go',
    '.csv': 'text',
    '.env': 'bash',
  };
  return map[ext] ?? 'text';
}

function isPreviewable(path: string): boolean {
  const ext = getExt(path);
  return ext === '.csv' || ext === '.json' || ext === '.svg' || ext === '.env' || ext === '.md' || ext === '.markdown';
}

function parseCsv(text: string): { headers: string[]; rows: string[][] } {
  const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length === 0) return { headers: [], rows: [] };
  const parseLine = (line: string): string[] => {
    const cells: string[] = [];
    let cur = '';
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        if (inQuotes && line[i + 1] === '"') {
          cur += '"';
          i++;
        } else {
          inQuotes = !inQuotes;
        }
      } else if (ch === ',' && !inQuotes) {
        cells.push(cur.trim());
        cur = '';
      } else {
        cur += ch;
      }
    }
    cells.push(cur.trim());
    return cells;
  };
  const headers = parseLine(lines[0]);
  const rows = lines.slice(1).map(parseLine);
  return { headers, rows };
}

function renderInlineMarkdown(text: string): React.ReactNode[] {
  const parts = text.split(/(`[^`]+`|\*\*[^*]+\*\*)/g);
  return parts.map((part, idx) => {
    if (part.startsWith('`') && part.endsWith('`') && part.length >= 2) {
      return (
        <code
          key={idx}
          className="rounded bg-surface-secondary px-1 py-0.5 font-mono text-[0.9em] text-ink"
        >
          {part.slice(1, -1)}
        </code>
      );
    }
    if (part.startsWith('**') && part.endsWith('**') && part.length >= 4) {
      return (
        <strong key={idx} className="font-semibold text-ink">
          {part.slice(2, -2)}
        </strong>
      );
    }
    return <React.Fragment key={idx}>{part}</React.Fragment>;
  });
}

function MarkdownPreview({ content }: { content: string }) {
  const lines = content.split(/\r?\n/);
  const elements: React.ReactNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    if (trimmed.startsWith('```')) {
      const lang = trimmed.slice(3).trim() || 'text';
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i]);
        i++;
      }
      i++;
      elements.push(
        <pre
          key={elements.length}
          className="my-2 overflow-x-auto rounded-md border border-line bg-surface-secondary/60 p-3 font-mono text-caption text-ink"
        >
          <Highlighted code={codeLines.join('\n')} lang={lang} />
        </pre>,
      );
      continue;
    }

    if (trimmed.startsWith('### ')) {
      elements.push(
        <h4 key={elements.length} className="mt-3 mb-1 text-small font-semibold text-ink">
          {renderInlineMarkdown(trimmed.slice(4))}
        </h4>,
      );
      i++;
      continue;
    }
    if (trimmed.startsWith('## ')) {
      elements.push(
        <h3 key={elements.length} className="mt-3 mb-1.5 text-base font-semibold text-ink">
          {renderInlineMarkdown(trimmed.slice(3))}
        </h3>,
      );
      i++;
      continue;
    }
    if (trimmed.startsWith('# ')) {
      elements.push(
        <h2 key={elements.length} className="mt-1 mb-2 text-lg font-semibold text-ink">
          {renderInlineMarkdown(trimmed.slice(2))}
        </h2>,
      );
      i++;
      continue;
    }

    if (trimmed.startsWith('> ')) {
      elements.push(
        <blockquote
          key={elements.length}
          className="my-2 border-l-2 border-accent pl-3 text-small italic text-muted"
        >
          {renderInlineMarkdown(trimmed.slice(2))}
        </blockquote>,
      );
      i++;
      continue;
    }

    if (/^[-*]\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^[-*]\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^[-*]\s+/, ''));
        i++;
      }
      elements.push(
        <ul key={elements.length} className="my-2 list-disc space-y-1 pl-5 text-small text-ink">
          {items.map((item, idx) => (
            <li key={idx}>{renderInlineMarkdown(item)}</li>
          ))}
        </ul>,
      );
      continue;
    }

    elements.push(
      <p key={elements.length} className="my-1.5 text-small leading-relaxed text-ink">
        {renderInlineMarkdown(trimmed)}
      </p>,
    );
    i++;
  }

  return <div className="p-4">{elements}</div>;
}

// ---------------------------------------------------------------------------
// Tree builder shared by FileWorkspace Explorer and FolderTree
// ---------------------------------------------------------------------------

interface ExplorerNode {
  name: string;
  path: string;
  kind: 'folder' | 'file';
  note?: string;
  size?: string;
  children: ExplorerNode[];
}

function sortTreeNodes(nodes: ExplorerNode[]): ExplorerNode[] {
  nodes.sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === 'folder' ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
  for (const n of nodes) {
    if (n.children.length > 0) sortTreeNodes(n.children);
  }
  return nodes;
}

function buildExplorerTree(
  items: Array<{ path: string; note?: string; size?: string; kind?: 'file' | 'folder' }>,
): ExplorerNode[] {
  const roots: ExplorerNode[] = [];
  const folderMap = new Map<string, ExplorerNode>();

  for (const item of items) {
    const clean = item.path.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    if (!clean) continue;
    const parts = clean.split('/').filter(Boolean);
    let currentList = roots;
    let accum = '';

    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      accum = accum ? `${accum}/${part}` : part;
      const isLast = i === parts.length - 1;
      const nodeKind: 'folder' | 'file' = isLast ? (item.kind ?? 'file') : 'folder';

      if (nodeKind === 'folder') {
        let folder = folderMap.get(accum);
        if (!folder) {
          folder = {
            name: part,
            path: accum,
            kind: 'folder',
            note: isLast ? item.note : undefined,
            size: isLast ? item.size : undefined,
            children: [],
          };
          folderMap.set(accum, folder);
          currentList.push(folder);
        } else if (isLast) {
          if (item.note) folder.note = item.note;
          if (item.size) folder.size = item.size;
        }
        currentList = folder.children;
      } else {
        currentList.push({
          name: part,
          path: accum,
          kind: 'file',
          note: item.note,
          size: item.size,
          children: [],
        });
      }
    }
  }

  return sortTreeNodes(roots);
}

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

// ---------------------------------------------------------------------------
// GenUIFolderTree (Visual tree + ASCII tree + filter + expand/collapse)
// ---------------------------------------------------------------------------

export type FolderTreeInput =
  | Array<string | { path: string; note?: string; size?: string; kind?: 'file' | 'folder' }>
  | Record<string, unknown>;

export interface GenUIFolderTreeProps {
  entries: FolderTreeInput;
  rootName?: string;
  title?: string;
}

function flattenNestedTree(
  obj: Record<string, unknown>,
  prefix = '',
): Array<{ path: string; note?: string; kind: 'file' | 'folder' }> {
  const out: Array<{ path: string; note?: string; kind: 'file' | 'folder' }> = [];
  for (const [key, val] of Object.entries(obj)) {
    const path = prefix ? `${prefix}/${key}` : key;
    if (val !== null && typeof val === 'object' && !Array.isArray(val)) {
      out.push({ path, kind: 'folder' });
      out.push(...flattenNestedTree(val as Record<string, unknown>, path));
    } else {
      out.push({ path, kind: 'file', note: typeof val === 'string' && val ? val : undefined });
    }
  }
  return out;
}

function toAsciiLines(nodes: ExplorerNode[], prefix = ''): string[] {
  const lines: string[] = [];
  nodes.forEach((node, idx) => {
    const isLast = idx === nodes.length - 1;
    const connector = isLast ? '└── ' : '├── ';
    const suffix = node.kind === 'folder' ? '/' : '';
    const note = node.note ? `  # ${node.note}` : '';
    lines.push(`${prefix}${connector}${node.name}${suffix}${note}`);
    if (node.children.length > 0) {
      const childPrefix = prefix + (isLast ? '    ' : '│   ');
      lines.push(...toAsciiLines(node.children, childPrefix));
    }
  });
  return lines;
}

export function GenUIFolderTree({ entries, rootName = 'project', title }: GenUIFolderTreeProps) {
  const [mode, setMode] = useState<'visual' | 'ascii'>('visual');
  const [filter, setFilter] = useState('');
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [copiedAscii, setCopiedAscii] = useState(false);

  const normalizedItems = useMemo(() => {
    if (Array.isArray(entries)) {
      return entries.map((item) =>
        typeof item === 'string'
          ? { path: item, kind: item.endsWith('/') ? ('folder' as const) : ('file' as const) }
          : {
              path: item.path,
              note: item.note,
              size: item.size,
              kind: item.kind ?? (item.path.endsWith('/') ? 'folder' : 'file'),
            },
      );
    }
    if (entries && typeof entries === 'object') {
      return flattenNestedTree(entries);
    }
    return [];
  }, [entries]);

  const filteredItems = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return normalizedItems;
    return normalizedItems.filter(
      (item) => item.path.toLowerCase().includes(q) || (item.note && item.note.toLowerCase().includes(q)),
    );
  }, [normalizedItems, filter]);

  const tree = useMemo(() => buildExplorerTree(filteredItems), [filteredItems]);

  const asciiText = useMemo(() => {
    return [`${rootName}/`, ...toAsciiLines(tree)].join('\n');
  }, [rootName, tree]);

  const collectFolderPaths = (nodes: ExplorerNode[]): string[] => {
    const paths: string[] = [];
    for (const n of nodes) {
      if (n.kind === 'folder') {
        paths.push(n.path);
        paths.push(...collectFolderPaths(n.children));
      }
    }
    return paths;
  };

  const expandAll = () => setCollapsed({});
  const collapseAll = () => {
    const next: Record<string, boolean> = {};
    for (const p of collectFolderPaths(tree)) next[p] = true;
    setCollapsed(next);
  };

  const copyAscii = async () => {
    try {
      await navigator.clipboard?.writeText(asciiText);
      setCopiedAscii(true);
      setTimeout(() => setCopiedAscii(false), 1500);
    } catch {
      // Clipboard may be unavailable in test environments
    }
  };

  const renderNodes = (nodes: ExplorerNode[], depth = 0): React.ReactNode =>
    nodes.map((node) => {
      if (node.kind === 'folder') {
        const isCollapsed = Boolean(collapsed[node.path]);
        return (
          <div key={node.path}>
            <button
              type="button"
              onClick={() => setCollapsed((p) => ({ ...p, [node.path]: !p[node.path] }))}
              style={{ paddingLeft: `${8 + depth * 14}px` }}
              className="flex w-full items-center justify-between gap-2 rounded px-2 py-1 text-left text-caption hover:bg-panel"
            >
              <span className="flex min-w-0 items-center gap-1.5">
                {isCollapsed ? <ChevronRight className="h-3.5 w-3.5 shrink-0 text-muted" /> : <ChevronDown className="h-3.5 w-3.5 shrink-0 text-muted" />}
                {isCollapsed ? <Folder className="h-3.5 w-3.5 shrink-0 text-amber-500" /> : <FolderOpen className="h-3.5 w-3.5 shrink-0 text-amber-500" />}
                <span className="truncate font-medium text-ink">{node.name}/</span>
              </span>
              {node.note && <span className="truncate text-caption text-muted">{node.note}</span>}
            </button>
            {!isCollapsed && <div>{renderNodes(node.children, depth + 1)}</div>}
          </div>
        );
      }
      return (
        <div
          key={node.path}
          style={{ paddingLeft: `${26 + depth * 14}px` }}
          className="flex items-center justify-between gap-2 rounded px-2 py-1 text-caption hover:bg-surface-secondary/40"
        >
          <span className="flex min-w-0 items-center gap-1.5">
            <FileIcon className="h-3.5 w-3.5 shrink-0 text-muted" />
            <span className="truncate text-ink">{node.name}</span>
          </span>
          <span className="flex shrink-0 items-center gap-2 text-caption text-muted">
            {node.note && <span>{node.note}</span>}
            {node.size && <span className="font-mono">{node.size}</span>}
          </span>
        </div>
      );
    });

  return (
    <div className="genui-stage overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line bg-surface-secondary/60 px-3 py-2">
        <div className="flex items-center gap-2">
          <FolderTree className="h-4 w-4 text-accent" />
          <span className="text-small font-semibold text-ink">{title || `${rootName}/`}</span>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <div className="inline-flex rounded-md border border-line bg-panel p-0.5">
            <button
              type="button"
              onClick={() => setMode('visual')}
              className={`rounded px-2 py-0.5 text-caption font-medium ${
                mode === 'visual' ? 'bg-accent-fill text-accent-fill-ink' : 'text-muted hover:text-ink'
              }`}
            >
              Visual
            </button>
            <button
              type="button"
              onClick={() => setMode('ascii')}
              className={`rounded px-2 py-0.5 text-caption font-medium ${
                mode === 'ascii' ? 'bg-accent-fill text-accent-fill-ink' : 'text-muted hover:text-ink'
              }`}
            >
              ASCII
            </button>
          </div>
          <Button variant="ghost" size="mini" onClick={copyAscii} aria-label="Copy ASCII">
            {copiedAscii ? <Check className="h-3.5 w-3.5 text-success" /> : <Copy className="h-3.5 w-3.5" />}
            Copy ASCII
          </Button>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line/70 px-3 py-1.5">
        <div className="relative min-w-[160px] flex-1">
          <Search className="pointer-events-none absolute top-2 left-2.5 h-3.5 w-3.5 text-muted" />
          <input
            type="text"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="Filter paths…"
            aria-label="Filter folder tree"
            className="w-full rounded-md border border-line bg-panel py-1 pr-2 pl-7 text-caption text-ink placeholder:text-muted focus:border-accent focus:outline-none"
          />
        </div>
        {mode === 'visual' && (
          <div className="flex items-center gap-1">
            <Button variant="ghost" size="mini" onClick={expandAll}>
              Expand all
            </Button>
            <Button variant="ghost" size="mini" onClick={collapseAll}>
              Collapse all
            </Button>
          </div>
        )}
      </div>

      <div className="max-h-[340px] overflow-auto p-2">
        {tree.length === 0 ? (
          <div className="p-3 text-caption text-muted">No matching paths.</div>
        ) : mode === 'ascii' ? (
          <pre className="overflow-x-auto rounded-lg bg-surface-secondary/40 p-3 font-mono text-caption leading-relaxed text-ink">
            {asciiText}
          </pre>
        ) : (
          renderNodes(tree)
        )}
      </div>
    </div>
  );
}
