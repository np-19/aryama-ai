import { lazy, Suspense, useContext, useRef, useState } from 'react';
import { ChevronDown, Download } from 'lucide-react';
import { BlockFrame } from '../BlockFrame';
import { BlockExpandedContext } from '../blockContext';
import { downloadBlob, downloadText } from '../exportImage';
import { fileTree } from '../formats/files';
import { zipBytes } from '../zip';
import { cn } from '../../lib/cn';
import { useWidth } from './useWidth';

// ```files — a file tree beside the selected file's code (a row of file names
// above it in narrow columns). FILE downloads the open file, ZIP all of them.

const CodeView = lazy(() =>
  import('../../components/chat/CodeBlock').then((module) => ({ default: module.CodeView }))
);

const TREE_MIN = 560;

function TreeRows({ nodes, depth, active, collapsed, onToggle, onOpen }) {
  return nodes.map((node) =>
    node.dir ? (
      <li key={node.path}>
        <button
          type="button"
          aria-expanded={!collapsed[node.path]}
          onClick={() => onToggle(node.path)}
          className="flex w-full items-center gap-1 py-0.5 pr-2 text-left font-mono text-caption text-muted transition-colors hover:text-ink"
          style={{ paddingLeft: 8 + depth * 12 }}
        >
          <ChevronDown
            aria-hidden="true"
            className={cn('size-3 shrink-0 transition-transform', collapsed[node.path] && '-rotate-90')}
          />
          <span className="truncate">{node.name}/</span>
        </button>
        {collapsed[node.path] ? null : (
          <ul className="m-0 list-none p-0">
            <TreeRows
              nodes={node.children}
              depth={depth + 1}
              active={active}
              collapsed={collapsed}
              onToggle={onToggle}
              onOpen={onOpen}
            />
          </ul>
        )}
      </li>
    ) : (
      <li key={node.path}>
        <button
          type="button"
          aria-current={active === node.index ? 'true' : undefined}
          onClick={() => onOpen(node.index)}
          className={cn(
            'block w-full truncate border-l-2 py-0.5 pr-2 text-left font-mono text-caption transition-colors',
            active === node.index
              ? 'border-accent bg-accent-tint text-ink'
              : 'border-transparent text-ink-soft hover:bg-hover hover:text-ink'
          )}
          style={{ paddingLeft: 6 + depth * 12 + 14 }}
        >
          {node.name}
        </button>
      </li>
    )
  );
}

function FilesBody({ files, active, onOpen, wide }) {
  const expanded = useContext(BlockExpandedContext);
  const [collapsed, setCollapsed] = useState({});
  const file = files[Math.min(active, files.length - 1)];
  const code = (
    <div className={cn('min-w-0 overflow-auto bg-code-bg', expanded ? 'max-h-[70vh]' : 'max-h-[440px]')}>
      <Suspense
        fallback={
          <pre className="m-0 px-3.5 py-3 font-mono text-small leading-[1.7] whitespace-pre text-code-ink">
            {file?.text}
          </pre>
        }
      >
        <CodeView language={file?.lang}>{file?.text || ''}</CodeView>
      </Suspense>
    </div>
  );
  if (!wide) {
    return (
      <div className="min-w-0 overflow-hidden rounded-bench border border-code-line">
        <div role="tablist" aria-label="Files" className="flex overflow-x-auto border-b border-code-line bg-code-panel">
          {files.map((f, i) => (
            <button
              key={f.path}
              type="button"
              role="tab"
              aria-selected={i === active}
              onClick={() => onOpen(i)}
              className={cn(
                'shrink-0 border-b-2 px-2.5 py-1.5 font-mono text-caption whitespace-nowrap transition-colors',
                i === active ? 'border-accent text-ink' : 'border-transparent text-code-muted hover:text-ink'
              )}
            >
              {f.path.split('/').pop()}
            </button>
          ))}
        </div>
        {file ? <p className="m-0 border-b border-code-line px-3 py-1 font-mono text-tiny text-code-muted">{file.path}</p> : null}
        {code}
      </div>
    );
  }
  return (
    <div className="grid min-w-0 grid-cols-[minmax(150px,200px)_minmax(0,1fr)] overflow-hidden rounded-bench border border-code-line">
      <nav aria-label="Files" className="min-w-0 overflow-y-auto border-r border-code-line bg-code-panel py-1.5">
        <ul className="m-0 list-none p-0">
          <TreeRows
            nodes={fileTree(files)}
            depth={0}
            active={active}
            collapsed={collapsed}
            onToggle={(p) => setCollapsed((c) => ({ ...c, [p]: !c[p] }))}
            onOpen={onOpen}
          />
        </ul>
      </nav>
      <div className="min-w-0">
        {file ? (
          <p className="m-0 border-b border-code-line bg-code-bg px-3.5 py-1 font-mono text-tiny text-code-muted">
            {file.path}
          </p>
        ) : null}
        {code}
      </div>
    </div>
  );
}

export const FilesBlock = ({ model, source, streaming }) => {
  const ref = useRef(null);
  const width = useWidth(ref);
  const [active, setActive] = useState(0);
  const files = model.files || [];
  const current = files[Math.min(active, Math.max(0, files.length - 1))];
  const lines = files.reduce((n, f) => n + (f.text ? f.text.split('\n').length : 0), 0);
  const status = files.length
    ? `${files.length} ${files.length === 1 ? 'file' : 'files'} · ${lines} lines`
    : undefined;

  const actions = files.length
    ? [
        {
          id: 'file',
          label: files.length === 1 ? 'Download file' : 'Download current file',
          icon: <Download />,
          onClick: () => current && downloadText(current.text, current.path)
        },
        ...(files.length > 1
          ? [
              {
                id: 'zip',
                label: 'Download all (.zip)',
                icon: <Download />,
                onClick: () =>
                  downloadBlob(
                    new Blob([zipBytes(files)], { type: 'application/zip' }),
                    `${(model.title || 'files').replace(/[^\w.-]+/g, '-').replace(/^-+|-+$/g, '') || 'files'}.zip`
                  )
              }
            ]
          : [])
      ]
    : [];

  return (
    <>
      <div ref={ref} className="min-w-0" />
      <BlockFrame
        kind="files"
        title={model.title || (files.length === 1 ? files[0].path : 'Files')}
        status={status}
        source={source}
        origin="model"
        streaming={streaming}
        empty={files.length === 0}
        emptyText="Waiting for files…"
        expandable
        actions={actions}
      >
        <FilesBody files={files} active={Math.min(active, Math.max(0, files.length - 1))} onOpen={setActive} wide={width >= TREE_MIN} />
      </BlockFrame>
    </>
  );
};
