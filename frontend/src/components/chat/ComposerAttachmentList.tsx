import { FileText, X } from 'lucide-react';
import { IconButton } from '../ui/IconButton';
import { MAX_UPLOAD_FILES } from '../../lib/constants';
import { formatBytes } from '../../lib/format';
import type { ComposerAttachment } from './ChatComposer';

interface ComposerAttachmentListProps {
  attachments: ComposerAttachment[];
  onRemove: (id: string) => void;
}

export function ComposerAttachmentList({ attachments, onRemove }: ComposerAttachmentListProps) {
  if (attachments.length === 0) return null;

  return (
    <div className="composer-attachments">
      <div className="composer-file-heading">
        <span>Attached files</span>
        <span className="font-mono tabular-nums">{attachments.length} / {MAX_UPLOAD_FILES}</span>
      </div>
      <ul aria-label="Attached files" className="composer-file-list">
        {attachments.map((att) => (
          <li key={att.id} className="composer-file">
            {att.isImage && att.previewUrl ? (
              <img
                src={att.previewUrl}
                alt=""
                className="composer-file-icon object-cover"
              />
            ) : (
              <span className="composer-file-icon"><FileText aria-hidden="true" /></span>
            )}
            <div className="min-w-0 flex-1">
              <p className="truncate text-small text-ink" title={att.name}>
                {att.name}
              </p>
              <p className="text-caption tabular-nums text-note">
                {formatBytes(att.size)}
              </p>
            </div>
            <IconButton
              size="sm"
              label={`Remove ${att.name}`}
              title="Remove attachment"
              onClick={() => onRemove(att.id)}
            >
              <X />
            </IconButton>
          </li>
        ))}
      </ul>
    </div>
  );
}
