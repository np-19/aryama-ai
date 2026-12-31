import { ApiError, apiRequest, uploadWithProgress, type UploadProgressEvent } from './api';
import { computeFileSha256 } from './fileHash';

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

type DirectUpload = { mode: 'direct'; id: string; url: string; headers: Record<string, string> };
type UploadResult = { source_id?: string };

function putSpaceFile(upload: DirectUpload, file: File, onTransfer: (progress: UploadProgressEvent) => void) {
  return new Promise<number>((resolve) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', upload.url);
    xhr.timeout = 15 * 60 * 1000;
    for (const [name, value] of Object.entries(upload.headers)) {
      xhr.setRequestHeader(name, value);
    }
    xhr.upload.onprogress = ({ loaded, total }) => {
      onTransfer({ loaded, total, percent: total > 0 ? Math.floor(loaded / total * 100) : 0 });
    };
    xhr.onload = () => resolve(xhr.status);
    xhr.onerror = xhr.ontimeout = xhr.onabort = () => resolve(0);
    xhr.send(file);
  });
}

async function completeDirectUpload(path: string) {
  try {
    return await apiRequest<UploadResult>(path, { method: 'POST' });
  } catch (error) {
    if (!(error instanceof ApiError) || (error.status !== 0 && error.status < 500)) throw error;
    await new Promise((resolve) => setTimeout(resolve, 750));
    return apiRequest<UploadResult>(path, { method: 'POST' });
  }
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
  const sha256 = await computeFileSha256(file);
  const upload = await apiRequest<DirectUpload | { mode: 'multipart' }>(`${path}/uploads`, {
    method: 'POST', body: { filename: file.name, size: file.size, ...(sha256 ? { sha256 } : {}) },
  });
  if (upload?.mode === 'direct') {
    const status = await putSpaceFile(upload, file, onTransfer);
    const uncertain = status === 0 || status === 412 || status >= 500;
    if ((status < 200 || status >= 300) && !uncertain) {
      throw new Error('File storage rejected the upload. Try uploading again.');
    }
    onIndexProgress('Verifying upload', null);
    try {
      const result = await completeDirectUpload(`${path}/uploads/${upload.id}/complete`);
      return result.source_id ?? null;
    } catch (error) {
      if (uncertain && error instanceof ApiError && error.status === 409) {
        throw new Error('Could not upload to file storage. Check your connection and try again.');
      }
      throw error;
    }
  }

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
