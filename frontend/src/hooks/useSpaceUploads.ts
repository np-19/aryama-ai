import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import type { Space, SpaceSource } from '../types/api';
import { createId } from '../lib/messages';
import { MAX_SPACE_FILE_BYTES, SPACE_FILE_SIZE_ERROR } from '../lib/constants';
import { uploadSpaceFile } from '../lib/spaceUpload';

type UploadStatus = 'queued' | 'uploading' | 'indexing' | 'accepted' | 'done' | 'error';

interface UploadQueueItem {
  id: string;
  sourceId?: string;
  deadline?: number;
  name: string;
  size: number;
  file?: File;
  status: UploadStatus;
  percent: number;
  indexProgress?: { label: string; percent: number | null };
  error: string | null;
}

export function useSpaceUploads(space: Space, sources?: SpaceSource[]) {
  const { id: spaceId } = space;
  const queryClient = useQueryClient();
  const [uploadQueue, setUploadQueue] = useState<UploadQueueItem[]>([]);
  const uploadingRef = useRef(false);
  // Once the persisted row arrives, it alone owns indexing, errors and readiness.
  useEffect(() => {
    const pending = uploadQueue.filter(item => item.deadline);
    if (!pending.length) return;
    const visible = new Set(sources?.map(source => source.id));
    if (pending.some(item => item.sourceId && visible.has(item.sourceId))) {
      setUploadQueue(items => items.filter(item => !item.sourceId || !visible.has(item.sourceId)));
      return;
    }
    const timer = setInterval(() => {
      const expired = new Set(pending.filter(item => (item.deadline ?? 0) <= Date.now()).map(item => item.id));
      if (expired.size) {
        setUploadQueue(items => items.filter(item => !expired.has(item.id)));
      }
      if (pending.some(item => item.sourceId)) {
        void queryClient.invalidateQueries({ queryKey: ['space', spaceId] }, { cancelRefetch: false });
      }
    }, 2500);
    return () => clearInterval(timer);
  }, [uploadQueue, sources, queryClient, spaceId]);

  const isUploading = uploadQueue.some((u) => u.status === 'queued' || u.status === 'uploading' || u.status === 'indexing');

  const updateQueueItem = (id: string, patch: Partial<UploadQueueItem>) => {
    setUploadQueue((prev) => prev.map((item) => (item.id === id ? { ...item, ...patch } : item)));
  };

  const runSingleUpload = async (item: UploadQueueItem, file: File): Promise<{ ok: boolean; error?: string }> => {
    updateQueueItem(item.id, { status: 'uploading', percent: 0, error: null, indexProgress: undefined });
    try {
      if (item.size > MAX_SPACE_FILE_BYTES) throw new Error(SPACE_FILE_SIZE_ERROR);
      const sourceId = await uploadSpaceFile(
        spaceId,
        item.id,
        file,
        ({ percent }) => updateQueueItem(item.id, {
          status: percent >= 100 ? 'indexing' : 'uploading',
          percent,
        }),
        (label, percent) => updateQueueItem(item.id, {
          status: 'indexing',
          indexProgress: { label, percent },
        }),
      );
      void queryClient.invalidateQueries({ queryKey: ['space', spaceId] });
      updateQueueItem(item.id, sourceId
        ? { status: 'accepted', sourceId, deadline: Date.now() + 10000, percent: 100, file: undefined }
        : { status: 'done', deadline: Date.now() + 2500, percent: 100, file: undefined });
      return { ok: true };
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message.trim() : '';
      const errorText = message || 'Upload failed. Check your connection and try again.';
      updateQueueItem(item.id, { status: 'error', error: errorText });
      return { ok: false, error: errorText };
    }
  };

  const invalidateSpaceQueries = () => {
    void queryClient.invalidateQueries({ queryKey: ['space', spaceId] });
    void queryClient.invalidateQueries({ queryKey: ['spaces'] });
    void queryClient.invalidateQueries({ queryKey: ['files'] });
    void queryClient.invalidateQueries({ queryKey: ['files-summary'] });
  };

  const handleUpload = async (fileList: File[] | File | null | undefined) => {
    const incoming = Array.isArray(fileList) ? fileList : fileList ? [fileList] : [];
    const valid = incoming.filter(Boolean);
    if (valid.length === 0) return;
    if (valid.length > 10) {
      toast.error('You can upload up to 10 files at a time.');
      return;
    }
    if (uploadingRef.current) {
      toast.info('Wait for the current upload batch to finish before adding more files.');
      return;
    }

    uploadingRef.current = true;
    try {
      const batchItems: UploadQueueItem[] = valid.map((file) => ({
        id: createId(),
        name: file.name,
        size: file.size,
        file,
        status: 'queued',
        percent: 0,
        error: null,
      }));

      setUploadQueue((prev) => [...prev.filter((i) => i.status !== 'done'), ...batchItems]);

      let succeeded = 0;
      let failed = 0;
      let lastError: string | undefined;
      let cursor = 0;

      const worker = async () => {
        while (cursor < batchItems.length) {
          const index = cursor++;
          const current = batchItems[index]!;
          const result = await runSingleUpload(current, valid[index]!);
          if (result.ok) {
            succeeded += 1;
          } else {
            failed += 1;
            lastError = result.error;
          }
        }
      };

      await Promise.all([worker(), worker()]);

      if (succeeded > 0 || failed > 0) {
        invalidateSpaceQueries();
      }

      if (succeeded > 0 && failed === 0) {
        toast.success(
          succeeded === 1
            ? `Uploaded ${batchItems[0]!.name} to ${space?.name || 'the Space'}.`
            : `Uploaded ${succeeded} files to ${space?.name || 'the Space'}.`,
        );
      } else if (succeeded > 0 && failed > 0) {
        toast.warning(`Uploaded ${succeeded} of ${succeeded + failed} files. ${failed} failed.`);
      } else if (failed > 0) {
        toast.error(failed === 1 ? (lastError || 'Could not add the file.') : `Could not add ${failed} files.`);
      }
    } finally {
      uploadingRef.current = false;
    }

  };

  const retryUpload = async (id: string) => {
    const target = uploadQueue.find((item) => item.id === id);
    if (!target || !target.file || target.status !== 'error') return;
    if (uploadingRef.current) {
      toast.info('Wait for the current upload batch to finish before retrying.');
      return;
    }
    uploadingRef.current = true;
    try {
      const result = await runSingleUpload(target, target.file);
      invalidateSpaceQueries();
      if (result.ok) {
        toast.success(`Uploaded ${target.name} to ${space?.name || 'the Space'}.`);
      } else {
        toast.error(result.error || 'Could not add the file.');
      }
    } finally {
      uploadingRef.current = false;
    }
  };

  const dismissUpload = (id: string) => setUploadQueue(items => items.filter(item => item.id !== id));
  return { uploadQueue, isUploading, handleUpload, retryUpload, dismissUpload };
}
