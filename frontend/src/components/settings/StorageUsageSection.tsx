import { useNavigate } from 'react-router';
import { FolderOpen } from 'lucide-react';
import { useFilesSummary } from '../../hooks/useFiles';
import { formatBytes } from '../../lib/format';
import type { StorageOrigin } from '../../types/api';
import { Button } from '../ui/Button';
import { ErrorState } from '../ui/ErrorState';
import { LoadingState } from '../ui/LoadingState';

const ORIGIN_LABELS: Array<[StorageOrigin, string]> = [
  ['space_file', 'Space files'],
  ['chat_document', 'Chat docs'],
  ['chat_image', 'Images'],
  ['generated_output', 'Generated'],
];

export interface StorageUsageSectionProps {
  onClose?: () => void;
}

export const StorageUsageSection = ({ onClose }: StorageUsageSectionProps) => {
  const navigate = useNavigate();
  const { data: summary, isLoading, isError, refetch } = useFilesSummary(true);

  const used = (summary?.used_bytes ?? 0) + (summary?.pending_bytes ?? 0);
  const quota = summary?.quota_bytes || 1;
  const pct = Math.min(100, Math.round((used / quota) * 100));

  return (
    <section className="settings-group settings-storage-overview" aria-labelledby="settings-storage-overview">
      <div className="settings-section-heading">
        <h3 id="settings-storage-overview">File storage</h3>
        {summary && <Button variant="ghost" onClick={() => { onClose?.(); navigate('/files'); }}>
          <FolderOpen aria-hidden="true" /> Manage files
        </Button>}
      </div>

      {isLoading ? (
        <LoadingState>Loading storage usage…</LoadingState>
      ) : isError && !summary ? (
        <ErrorState
          className="settings-status"
          message="Could not load storage usage."
          onRetry={() => refetch()}
        />
      ) : summary ? (
        <div className="settings-storage-report">
          <p><strong>{formatBytes(used)}</strong> of {formatBytes(summary.quota_bytes)}</p>
          <div
            className="settings-storage-track"
            role="meter"
            aria-labelledby="settings-storage-overview"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={pct}
            aria-valuetext={`${formatBytes(used)} / ${formatBytes(summary.quota_bytes)}`}
          >
            <div
              className={pct >= 90 ? 'is-near-quota' : undefined}
              style={{ width: `${pct}%` }}
            />
          </div>
          <p>{summary.file_count} of {summary.max_files} files</p>
          <dl className="settings-storage-breakdown">
            {ORIGIN_LABELS.map(([origin, label]) => {
              const entry = summary.by_origin[origin];
              return (
                <div key={origin}>
                  <dt>{label}</dt>
                  <dd>{formatBytes(entry?.bytes ?? 0)} ({entry?.count ?? 0})</dd>
                </div>
              );
            })}
          </dl>
        </div>
      ) : null}
    </section>
  );
};
