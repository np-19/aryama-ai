import React, { useMemo, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  File as FileIcon,
  Folder,
  FolderOpen,
  FolderTree,
  Search
} from 'lucide-react';
import { Button } from '../ui/Button';

// ---------------------------------------------------------------------------
// Tree builder shared by FileWorkspace Explorer and FolderTree
// ---------------------------------------------------------------------------

export interface ExplorerNode {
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

export function buildExplorerTree(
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
