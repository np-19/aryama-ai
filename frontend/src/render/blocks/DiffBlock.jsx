import { useContext, useRef, useState } from 'react';
import { Download } from 'lucide-react';
import { BlockFrame } from '../BlockFrame';
import { BlockExpandedContext } from '../blockContext';
import { downloadText } from '../exportImage';
import { diffToPatch, splitRows } from '../formats/diff';
import { cn } from '../../lib/cn';
import { useWidth } from './useWidth';

// ```diff — one section per file (path, +N −M), hunks with line numbers, added
// and removed rows tinted (--add-tint / --del-tint) and signed, so the change
// never depends on colour alone. UNIFIED/SPLIT when the block is wide enough.

const SPLIT_MIN = 720;

const ROW = {
  add: 'bg-(--add-tint)',
  del: 'bg-(--del-tint)',
  ctx: '',
  note: ''
};
const SIGN = { add: '+', del: '−', ctx: ' ', note: ' ' };
const SIGN_TONE = { add: 'text-ok', del: 'text-danger', ctx: 'text-note', note: 'text-note' };

const Gutter = ({ n }) => (
  <td className="w-px border-r border-line px-2 text-right align-top text-note select-none tabular-nums">
    {n ?? ''}
  </td>
);

const Cell = ({ line }) =>
  line ? (
    <>
      <td className={cn('w-px pl-2 align-top select-none', SIGN_TONE[line.t])} aria-hidden="true">
        {SIGN[line.t]}
      </td>
      <td className={cn('pr-3 pl-1 align-top whitespace-pre', line.t === 'note' && 'text-note italic')}>
        {line.t === 'add' ? <span className="sr-only">added: </span> : null}
        {line.t === 'del' ? <span className="sr-only">removed: </span> : null}
        {line.text || ' '}
      </td>
    </>
  ) : (
    <td colSpan={2} className="bg-hover" />
  );

const HunkHeader = ({ hunk, cols }) =>
  hunk.header ? (
    <tr>
      <td colSpan={cols} className="border-y border-line bg-hover px-2 py-0.5 text-note">
        {hunk.header}
      </td>
    </tr>
  ) : null;

function UnifiedTable({ file }) {
  return (
    <table className="w-full border-collapse font-mono text-block leading-[1.65]">
      <tbody>
        {file.hunks.map((hunk, hi) => (
          <HunkRows key={hi} hunk={hunk} />
        ))}
      </tbody>
    </table>
  );
}

const HunkRows = ({ hunk }) => (
  <>
    <HunkHeader hunk={hunk} cols={4} />
    {hunk.lines.map((line, i) => (
      <tr key={i} data-line={line.t} className={ROW[line.t]}>
        <Gutter n={line.a} />
        <Gutter n={line.b} />
        <Cell line={line} />
      </tr>
    ))}
  </>
);

function SplitTable({ file }) {
  return (
    <table className="w-full table-fixed border-collapse font-mono text-block leading-[1.65]">
      <colgroup>
        <col className="w-12" />
        <col className="w-5" />
        <col />
        <col className="w-12" />
        <col className="w-5" />
        <col />
      </colgroup>
      <tbody>
        {file.hunks.map((hunk, hi) => (
          <SplitHunk key={hi} hunk={hunk} />
        ))}
      </tbody>
    </table>
  );
}

const SplitHunk = ({ hunk }) => (
  <>
    <HunkHeader hunk={hunk} cols={6} />
    {splitRows(hunk).map((row, i) => (
      <tr key={i} data-split-row="">
        <Side line={row.left} n={row.left?.a} />
        <Side line={row.right} n={row.right?.b} border />
      </tr>
    ))}
  </>
);

const Side = ({ line, n, border }) => (
  <>
    <td
      className={cn(
        'border-r border-line px-2 text-right align-top text-note select-none tabular-nums',
        border && 'border-l',
        line && ROW[line.t]
      )}
    >
      {line ? (n ?? '') : ''}
    </td>
    {line ? (
      <>
        <td className={cn('pl-2 align-top select-none', SIGN_TONE[line.t], ROW[line.t])} aria-hidden="true">
          {SIGN[line.t]}
        </td>
        <td className={cn('overflow-hidden pr-3 pl-1 align-top text-ellipsis whitespace-pre', ROW[line.t])}>
          {line.text || ' '}
        </td>
      </>
    ) : (
      <td colSpan={2} className="bg-hover" />
    )}
  </>
);

const Counts = ({ added, removed }) => (
  <span className="shrink-0 font-mono text-caption tabular-nums">
    <span className="text-ok">+{added}</span> <span className="text-danger">−{removed}</span>
  </span>
);

function DiffBody({ model, split }) {
  const expanded = useContext(BlockExpandedContext);
  const files = model.files || [];
  const showHeads = files.length > 1 || files.some((f) => f.path);
  return (
    <div className="flex min-w-0 flex-col gap-3">
      {files.map((file, fi) => (
        <section key={fi} className="min-w-0 overflow-hidden rounded-bench border border-line bg-(--surface)">
          {showHeads ? (
            <div className="flex items-baseline justify-between gap-3 border-b border-line px-2.5 py-1.5">
              <span className="min-w-0 truncate font-mono text-caption text-ink">
                {file.oldPath && file.path && file.oldPath !== file.path
                  ? `${file.oldPath} → ${file.path}`
                  : file.path || file.oldPath || 'changes'}
              </span>
              <Counts added={file.added} removed={file.removed} />
            </div>
          ) : null}
          <div className={cn('overflow-auto text-ink-soft', expanded ? 'max-h-[70vh]' : 'max-h-[460px]')}>
            {split ? <SplitTable file={file} /> : <UnifiedTable file={file} />}
          </div>
        </section>
      ))}
    </div>
  );
}

export const DiffBlock = ({ model, source, streaming }) => {
  const ref = useRef(null);
  const width = useWidth(ref);
  const [mode, setMode] = useState('unified');
  const files = model.files || [];
  const canSplit = width >= SPLIT_MIN;
  const split = canSplit && mode === 'split';
  const title = model.title || (files.length === 1 ? files[0].path : '') || 'Changes';
  const status = files.length
    ? `+${model.added} −${model.removed}${files.length > 1 ? ` · ${files.length} files` : ''}`
    : undefined;

  const actions = files.length
    ? [
        {
          id: 'download',
          label: 'Download patch',
          icon: <Download />,
          onClick: () => downloadText(diffToPatch(model), title, { ext: 'patch', type: 'text/x-diff' })
        }
      ]
    : [];

  return (
    <>
      <div ref={ref} className="min-w-0" />
      <BlockFrame
        kind="diff"
        title={title}
        status={status}
        source={source}
        origin="model"
        streaming={streaming}
        empty={files.length === 0}
        emptyText="Waiting for changes…"
        expandable
        segmented={
          files.length && canSplit
            ? {
                value: mode,
                onChange: setMode,
                ariaLabel: 'Diff layout',
                options: [
                  { value: 'unified', label: 'Unified' },
                  { value: 'split', label: 'Split' }
                ]
              }
            : undefined
        }
        actions={actions}
      >
        <DiffBody model={model} split={split} />
      </BlockFrame>
    </>
  );
};
