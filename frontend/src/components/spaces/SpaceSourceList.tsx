import type { SpaceDetailResponse } from '../../hooks/useSpaces';
import type { SpaceSourceKind } from '../../types/api';
import './space-study.css';

const SOURCE_LABELS: Record<SpaceSourceKind, string> = {
  file: 'File',
  url: 'Link',
  note: 'Note',
  github_repo: 'Repository'
};

export const SpaceSourceList = ({ detail, limit }: { detail?: SpaceDetailResponse; limit?: number }) => {
  const sources = detail?.sources ?? [];
  const linkedFiles = new Set(sources.map((source) => source.document_id));
  const entries = [
    ...sources.map((source) => ({
      id: `source-${source.id}`,
      title: source.title,
      label: SOURCE_LABELS[source.kind],
      date: source.updated_at || source.created_at
    })),
    ...(detail?.files ?? []).filter((file) => !linkedFiles.has(file.id)).map((file) => ({
      id: `file-${file.id}`,
      title: file.filename,
      label: 'File',
      date: file.created_at
    }))
  ].sort((a, b) => (b.date ?? '').localeCompare(a.date ?? '')).slice(0, limit);

  if (!entries.length) return <p className="study-row-meta">No sources have been added to this Space.</p>;

  return (
    <ul className="study-source-list">
      {entries.map((entry) => (
        <li key={entry.id}>
          <span className="study-row-title">{entry.title}</span>
          <span className="study-row-meta">{entry.label}</span>
        </li>
      ))}
    </ul>
  );
};
