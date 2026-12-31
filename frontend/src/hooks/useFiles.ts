import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiRequest } from '../lib/api';
import { useAuthStore, type AuthState } from '../store/useAuthStore';
import type { StorageOrigin, StorageSummary, UserFilesResponse } from '../types/api';

const isAuthenticated = (state: AuthState): boolean =>
  state.status === 'authenticated' && Boolean(state.token);

export interface FilesQueryParams {
  q?: string;
  origin?: 'all' | StorageOrigin;
  space_id?: string | null;
  sort?: 'newest' | 'oldest' | 'largest' | 'smallest' | 'name';
  limit?: number;
  offset?: number;
}

export async function downloadProtectedFile(path: string, filename: string): Promise<void> {
  const response = await apiRequest(path, { rawResponse: true }) as Response;
  let url: string;
  let release: (() => void) | undefined;
  if (response.headers.get('content-type')?.startsWith('application/json')) {
    const data = (await response.json()) as { url: string };
    url = data.url;
  } else {
    url = URL.createObjectURL(await response.blob());
    release = () => URL.revokeObjectURL(url);
  }
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  if (release) window.setTimeout(release, 1000);
}

export const useFilesSummary = (enabled = true) => {
  const authenticated = useAuthStore(isAuthenticated);
  return useQuery<StorageSummary>({
    queryKey: ['files-summary'],
    queryFn: () => apiRequest<StorageSummary>('/api/files/summary'),
    enabled: authenticated && enabled,
    staleTime: 20 * 1000,
  });
};

export const useUserFiles = (params: FilesQueryParams, enabled = true) => {
  const authenticated = useAuthStore(isAuthenticated);
  const query = new URLSearchParams();
  if (params.q) query.set('q', params.q);
  if (params.origin && params.origin !== 'all') query.set('origin', params.origin);
  if (params.space_id) query.set('space_id', params.space_id);
  if (params.sort) query.set('sort', params.sort);
  if (params.limit != null) query.set('limit', String(params.limit));
  if (params.offset != null) query.set('offset', String(params.offset));
  const qs = query.toString();

  return useQuery<UserFilesResponse>({
    queryKey: ['files', params],
    queryFn: () => apiRequest<UserFilesResponse>(`/api/files${qs ? `?${qs}` : ''}`),
    enabled: authenticated && enabled,
    staleTime: 15 * 1000,
  });
};

export const useDeleteUserFile = () => {
  const queryClient = useQueryClient();
  return useMutation<{ status: string; id: string; freed_bytes: number }, Error, string>({
    mutationFn: (fileId) => apiRequest(`/api/files/${fileId}`, { method: 'DELETE' }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['files'] });
      void queryClient.invalidateQueries({ queryKey: ['files-summary'] });
      void queryClient.invalidateQueries({ queryKey: ['spaces'] });
      void queryClient.invalidateQueries({ queryKey: ['space'] });
    },
  });
};

export const useBulkDeleteUserFiles = () => {
  const queryClient = useQueryClient();
  return useMutation<{ deleted_ids: string[]; freed_bytes: number }, Error, string[]>({
    mutationFn: (ids) => apiRequest('/api/files/bulk-delete', { method: 'POST', body: { ids } }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['files'] });
      void queryClient.invalidateQueries({ queryKey: ['files-summary'] });
      void queryClient.invalidateQueries({ queryKey: ['spaces'] });
      void queryClient.invalidateQueries({ queryKey: ['space'] });
    },
  });
};

export const useSaveFileToSpace = () => {
  const queryClient = useQueryClient();
  return useMutation<unknown, Error, { fileId: string; spaceId: string }>({
    mutationFn: ({ fileId, spaceId }) =>
      apiRequest(`/api/files/${fileId}/save-to-space`, {
        method: 'POST',
        body: { space_id: spaceId },
      }),
    onSuccess: (_data, { spaceId }) => {
      void queryClient.invalidateQueries({ queryKey: ['files'] });
      void queryClient.invalidateQueries({ queryKey: ['files-summary'] });
      void queryClient.invalidateQueries({ queryKey: ['spaces'] });
      void queryClient.invalidateQueries({ queryKey: ['space', spaceId] });
    },
  });
};
