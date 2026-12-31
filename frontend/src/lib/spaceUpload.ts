import { apiRequest, uploadWithProgress, type UploadProgressEvent } from './api';

const labels = {
  reading: 'Reading file',
  extracting: 'Extracting text',
  checking_ocr: 'Checking pages for OCR',
  ocr: 'Reading scanned pages',
  embedding: 'Embedding text',
  storing: 'Saving file',
  saving: 'Saving index',
};

export function describeIndexProgress(value: unknown) {
  if (!value || typeof value !== 'object' || !('stage' in value)) return null;
  const { stage } = value;
  if (typeof stage !== 'string' || !Object.hasOwn(labels, stage)) return null;

  const completed = 'completed' in value ? value.completed : null;
  const total = 'total' in value ? value.total : null;
  const percent = typeof completed === 'number' && Number.isFinite(completed)
    && typeof total === 'number' && Number.isFinite(total) && total > 0
    ? Math.floor(Math.min(1, Math.max(0, completed / total)) * 100)
    : null;
  return { label: labels[stage as keyof typeof labels], percent };
}

export const uploadSpaceFile = async (
  spaceId: string,
  uploadId: string,
  file: File,
  onTransfer: (progress: UploadProgressEvent) => void,
  onIndexProgress: (label: string, percent: number | null) => void,
) => {
  const encodedId = encodeURIComponent(uploadId);
  const path = `/api/spaces/${spaceId}/files`;
  const form = new FormData();
  form.append('files', file);
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let polling = false;

  const poll = async () => {
    try {
      const progress = describeIndexProgress(await apiRequest<unknown>(`${path}/progress/${encodedId}`, {
        signal: controller.signal,
        handleUnauthorized: false,
      }));
      if (!controller.signal.aborted && progress) {
        onIndexProgress(progress.label, progress.percent);
      }
    } catch {
      // The upload response owns success and failure. Polling can recover on its next tick.
    } finally {
      if (!controller.signal.aborted) timer = setTimeout(poll, 500);
    }
  };

  try {
    const result = await uploadWithProgress<{ source_id?: string }>(`${path}?upload_id=${encodedId}`, form, {
      onProgress: (progress) => {
        onTransfer(progress);
        if (progress.percent === 100 && !polling) {
          polling = true;
          void poll();
        }
      },
    });
    return result?.source_id ?? null;
  } finally {
    controller.abort();
    clearTimeout(timer);
  }
};
