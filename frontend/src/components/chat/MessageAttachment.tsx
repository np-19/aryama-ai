import { useEffect, useState } from 'react';
import { Download, FileText, Maximize2 } from 'lucide-react';
import { toast } from 'sonner';
import { CircleProgress } from '../ui/CircleProgress';
import { PlainButton } from '../ui/ListRow';
import { downloadProtectedFile } from '../../hooks/useFiles';
import { apiRequest, assetUrl } from '../../lib/api';
import { formatBytes } from '../../lib/format';
import type { AttachmentLike } from '../../lib/inspector';

export interface MessageAttachmentItem extends AttachmentLike {
  id?: string;
  download_path?: string;
  preview_content_type?: string;
  generated?: boolean;
  deleted?: boolean;
  uploading?: boolean;
  previewFile?: File;
  is_image?: boolean;
  url?: string;
  previewUrl?: string;
  filename?: string;
  name?: string;
  size?: number;
  isImage?: boolean;
}

interface AttachmentSource {
  url: string;
  release?: () => void;
}

async function getAttachmentSource(path: string, signal?: AbortSignal): Promise<AttachmentSource> {
  const response = await apiRequest(path, { signal, rawResponse: true }) as Response;
  if (response.headers.get('content-type')?.startsWith('application/json')) {
    const { url } = (await response.json()) as { url: string };
    return { url };
  }
  const url = URL.createObjectURL(await response.blob());
  return { url, release: () => URL.revokeObjectURL(url) };
}

interface PreviewState {
  file?: File;
  path?: string;
  url: string;
  signed?: boolean;
}

interface MessageAttachmentProps {
  attachment: MessageAttachmentItem;
  onPreview: (url: string) => void;
}

export function MessageAttachment({ attachment, onPreview }: MessageAttachmentProps) {
  const [preview, setPreview] = useState<PreviewState | null>(null);
  const [downloading, setDownloading] = useState(false);
  const { download_path: path, preview_content_type: previewType, previewFile } = attachment;
  const name = attachment.filename || attachment.name || 'Attachment';
  const isImage = attachment.is_image || attachment.isImage;
  const legacyUrl = attachment.url || attachment.previewUrl;

  useEffect(() => {
    if (!isImage) return;
    if (previewFile) {
      const url = URL.createObjectURL(previewFile);
      setPreview({ file: previewFile, url });
      return () => URL.revokeObjectURL(url);
    }
    if (!path || !previewType) return;
    const controller = new AbortController();
    let release: (() => void) | undefined;
    getAttachmentSource(path, controller.signal).then((source) => {
      if (controller.signal.aborted) {
        source.release?.();
        return;
      }
      release = source.release;
      setPreview({ path, url: source.url, signed: !source.release });
    }).catch(() => {});
    return () => {
      controller.abort();
      release?.();
    };
  }, [isImage, path, previewFile, previewType]);

  const previewUrl = previewFile
    ? (preview?.file === previewFile ? preview.url : null)
    : (path ? (preview?.path === path ? preview.url : null) : (legacyUrl && assetUrl(legacyUrl)));

  if (attachment.deleted) {
    return (
      <div className="chat-attachment" data-state="removed" title={`${name} was deleted`}>
        <FileText className="size-3.5 shrink-0 text-muted" />
        <span className="chat-attachment-name line-through">{name}</span>
        <span className="text-caption text-muted">Removed</span>
      </div>
    );
  }

  if (isImage && previewUrl) {
    const isSigned = preview?.signed;
    const openPreview = async () => {
      try {
        // A thumbnail can stay on screen longer than its signed URL is valid.
        const url = isSigned && path ? (await getAttachmentSource(path)).url : previewUrl;
        onPreview(url);
      } catch {
        toast.error('Could not open attachment.');
      }
    };
    return (
      <PlainButton
        onClick={openPreview}
        className="chat-attachment"
        title={`Preview ${name}`}
      >
        <img src={previewUrl} alt="" className="size-7 shrink-0 rounded-sm object-cover" />
        <span className="chat-attachment-name">{name}</span>
        <Maximize2 aria-hidden="true" className="size-3.5 shrink-0 text-muted" />
        {attachment.uploading && (
          <CircleProgress value={null} size={14} strokeWidth={2} label={`Uploading ${name}`} />
        )}
      </PlainButton>
    );
  }

  const download = async () => {
    if (!path) return;
    setDownloading(true);
    try {
      await downloadProtectedFile(path, name);
    } catch {
      toast.error('Could not download attachment.');
    } finally {
      setDownloading(false);
    }
  };

  if (path) {
    return (
      <PlainButton
        onClick={download}
        disabled={downloading}
        className="chat-attachment"
        title={`Download ${name}`}
      >
        <FileText className="size-3.5 shrink-0 text-muted" />
        <span className="chat-attachment-name">{name}</span>
        {attachment.size ? <span className="meta text-caption text-faint">{formatBytes(attachment.size)}</span> : null}
        <Download aria-hidden="true" className="size-3.5 shrink-0 text-muted" />
      </PlainButton>
    );
  }

  return (
    <div className="chat-attachment" title={name}>
      {attachment.uploading ? (
        <CircleProgress value={null} size={14} strokeWidth={2} label={`Uploading ${name}`} />
      ) : (
        <FileText className="size-3.5 shrink-0 text-muted" />
      )}
      <span className="chat-attachment-name">{name}</span>
      {attachment.size ? <span className="meta text-caption text-faint">{formatBytes(attachment.size)}</span> : null}
    </div>
  );
}
