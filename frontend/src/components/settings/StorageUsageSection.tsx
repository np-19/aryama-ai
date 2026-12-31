import { useNavigate } from 'react-router';
import { FolderOpen } from 'lucide-react';
import { useFilesSummary } from '../../hooks/useFiles';
import { formatBytes } from '../../lib/format';
import type { StorageOrigin } from '../../types/api';
import { Button } from '../ui/Button';
import { Skeleton } from '../ui/Skeleton';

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
    <section className="settings-group" aria-labelledby="settings-storage-overview">
      <div className="settings-section-heading">
        <h4 id="settings-storage-overview">File storage</h4>
        {summary && (
          <span>
            {formatBytes(used)} / {formatBytes(summary.quota_bytes)} · {summary.file_count} / {summary.max_files} files
          </span>
        )}
      </div>

      {isLoading ? (
        <Skeleton className="block h-20 w-full rounded-surface" />
      ) : isError && !summary ? (
        <div className="settings-status" role="alert">
          <p>Could not load storage usage.</p>
          <Button variant="outline" onClick={() => refetch()}>Retry</Button>
        </div>
      ) : summary ? (
        <div className="space-y-3 rounded-surface border border-line bg-canvas p-3">
          <div className="h-2 w-full overflow-hidden rounded-full bg-surface-tertiary">
            <div
              className={`h-full transition-all ${pct >= 90 ? 'bg-danger' : 'bg-accent'}`}
              style={{ width: `${pct}%` }}
            />
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 text-caption text-muted">
            <div className="flex flex-wrap gap-x-3 gap-y-1">
              {ORIGIN_LABELS.map(([origin, label]) => {
                const entry = summary.by_origin[origin];
                return (
                  <span key={origin}>
                    {label}: {formatBytes(entry?.bytes ?? 0)} ({entry?.count ?? 0})
                  </span>
                );
              })}
            </div>
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                onClose?.();
                navigate('/files');
              }}
            >
              <FolderOpen className="size-3.5" aria-hidden="true" />
              Manage files
            </Button>
          </div>
        </div>
      ) : null}
    </section>
  );
};
