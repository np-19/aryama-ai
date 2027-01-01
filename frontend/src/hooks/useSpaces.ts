import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import type { ChatSession, Space, SpaceDocument, SpaceProgressItem, SpaceProgressLevel, SpaceSource } from '../types/api';
import { ApiError, apiRequest } from '../lib/api';
import { useAuthStore, type AuthState } from '../store/useAuthStore';

const isAuthenticated = (state: AuthState): boolean =>
  state.status === 'authenticated' && Boolean(state.token);

export interface SpaceListItem extends Space {
  latest_chat?: { id: string; [key: string]: unknown } | null;
  activity_at: string;
  file_count?: number;
  source_count?: number;
}

export interface SpaceDetailResponse {
  space: Space;
  files?: SpaceDocument[];
  sources?: SpaceSource[];
  sessions?: ChatSession[];
  sessions_has_more?: boolean;
  [key: string]: unknown;
}

export const useSpaces = () => {
  const authenticated = useAuthStore(isAuthenticated);

  return useQuery<SpaceListItem[], ApiError>({
    queryKey: ['spaces'],
    queryFn: () => apiRequest<SpaceListItem[]>('/api/spaces'),
    enabled: authenticated,
    staleTime: 30 * 1000,
    retry: (count, error) => error?.status !== 401 && count < 1
  });
};

export const useSpaceDetail = (
  spaceId: string | null | undefined,
  { enabled = true }: { enabled?: boolean } = {}
) => {
  const authenticated = useAuthStore(isAuthenticated);

  const detail = useQuery<SpaceDetailResponse, ApiError>({
    queryKey: ['space', spaceId],
    queryFn: () => apiRequest<SpaceDetailResponse>(`/api/spaces/${spaceId}`),
    enabled: authenticated && enabled && Boolean(spaceId),
    staleTime: 20 * 1000,
    retry: (count, error) => error?.status !== 401 && error?.status !== 404 && count < 1
  });
  const sources = detail.data?.sources;
  const indexing = sources?.some((source) => source.status === 'queued' || source.status === 'syncing');
  useQuery({
    queryKey: ['space-source-status', spaceId],
    enabled: authenticated && enabled && Boolean(spaceId && indexing),
    refetchInterval: 2500,
    queryFn: async () => {
      const status = await apiRequest<Pick<SpaceSource, 'id' | 'status' | 'updated_at'>[]>(
        `/api/spaces/${spaceId}/source-status`
      );
      const previous = new Map(sources?.map((source) => [source.id, source]));
      if (status.length !== previous.size || status.some((source) => {
        const prior = previous.get(source.id);
        return source.status !== prior?.status || source.updated_at !== prior?.updated_at;
      })) {
        await detail.refetch();
      }
      return status;
    }
  });
  return detail;
};

export interface CreateSpaceInput {
  name: string;
  icon?: string;
  description?: string;
  system_instruction?: string;
}

export const useCreateSpace = () => {
  const queryClient = useQueryClient();

  return useMutation<Space, ApiError, CreateSpaceInput>({
    mutationFn: ({ name, icon, description = '', system_instruction = '' }) =>
      apiRequest<Space>('/api/spaces', {
        method: 'POST',
        body: { name, icon, description, system_instruction }
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['spaces'] });
    }
  });
};

export const useUpdateSpace = (spaceId: string) => {
  const queryClient = useQueryClient();

  return useMutation<Space, ApiError, Partial<Space>>({
    mutationFn: (payload) =>
      apiRequest<Space>(`/api/spaces/${spaceId}`, {
        method: 'PATCH',
        body: payload
      }),
    onSuccess: (updated) => {
      queryClient.setQueryData<SpaceListItem[]>(['spaces'], (spaces) =>
        spaces?.map((space) => (space.id === spaceId ? { ...space, ...updated } : space))
      );
      queryClient.setQueryData<SpaceDetailResponse>(['space', spaceId], (detail) =>
        detail && { ...detail, space: { ...detail.space, ...updated } }
      );
      void queryClient.invalidateQueries({ queryKey: ['spaces'] });
      void queryClient.invalidateQueries({ queryKey: ['space', spaceId] });
      void queryClient.invalidateQueries({ queryKey: ['sessions'] });
    }
  });
};

export const useDeleteSpace = () => {
  const queryClient = useQueryClient();

  return useMutation<unknown, ApiError, string>({
    mutationFn: (spaceId) => apiRequest(`/api/spaces/${spaceId}`, { method: 'DELETE' }),
    onSuccess: (_, spaceId) => {
      void queryClient.invalidateQueries({ queryKey: ['spaces'] });
      void queryClient.invalidateQueries({ queryKey: ['sessions'] });
      void queryClient.invalidateQueries({ queryKey: ['files'] });
      void queryClient.invalidateQueries({ queryKey: ['files-summary'] });
      queryClient.removeQueries({ queryKey: ['space', spaceId] });
    }
  });
};

export const useDeleteSpaceFile = (spaceId: string) => {
  const queryClient = useQueryClient();

  return useMutation<unknown, ApiError, string>({
    mutationFn: (documentId) =>
      apiRequest(`/api/spaces/${spaceId}/files/${documentId}`, {
        method: 'DELETE'
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['spaces'] });
      void queryClient.invalidateQueries({ queryKey: ['space', spaceId] });
      void queryClient.invalidateQueries({ queryKey: ['files'] });
      void queryClient.invalidateQueries({ queryKey: ['files-summary'] });
    }
  });
};

export type CreateSpaceSourceInput =
  | { kind: 'note'; title: string; content: string }
  | { kind: 'url'; url: string; title?: string; crawl_mode?: 'page' | 'docs_prefix'; max_pages?: number }
  | {
      kind: 'github_repo';
      connection_id?: string | null;
      owner?: string;
      repo?: string;
      url?: string;
      branch?: string;
      path_prefix?: string;
      installation_id?: string;
      include_issues?: boolean;
      include_prs?: boolean;
    };

export const useCreateSpaceSource = (spaceId: string) => {
  const queryClient = useQueryClient();

  return useMutation<SpaceSource, ApiError, CreateSpaceSourceInput>({
    mutationFn: (payload) =>
      apiRequest<SpaceSource>(`/api/spaces/${spaceId}/sources`, {
        method: 'POST',
        body: payload
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['spaces'] });
      void queryClient.invalidateQueries({ queryKey: ['space', spaceId] });
      void queryClient.invalidateQueries({ queryKey: ['files'] });
      void queryClient.invalidateQueries({ queryKey: ['files-summary'] });
    }
  });
};

export const useUpdateSpaceSource = (spaceId: string) => {
  const queryClient = useQueryClient();

  return useMutation<SpaceSource, ApiError, { sourceId: string; body: Record<string, unknown> }>({
    mutationFn: ({ sourceId, body }) =>
      apiRequest<SpaceSource>(`/api/spaces/${spaceId}/sources/${sourceId}`, {
        method: 'PATCH',
        body
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['spaces'] });
      void queryClient.invalidateQueries({ queryKey: ['space', spaceId] });
      void queryClient.invalidateQueries({ queryKey: ['files'] });
      void queryClient.invalidateQueries({ queryKey: ['files-summary'] });
    }
  });
};

export const useSyncSpaceSource = (spaceId: string) => {
  const queryClient = useQueryClient();

  return useMutation<SpaceSource, ApiError, string>({
    mutationFn: (sourceId) =>
      apiRequest<SpaceSource>(`/api/spaces/${spaceId}/sources/${sourceId}/sync`, {
        method: 'POST'
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['space', spaceId] });
    }
  });
};

export const useDeleteSpaceSource = (spaceId: string) => {
  const queryClient = useQueryClient();

  return useMutation<unknown, ApiError, string>({
    mutationFn: (sourceId) =>
      apiRequest(`/api/spaces/${spaceId}/sources/${sourceId}`, {
        method: 'DELETE'
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['spaces'] });
      void queryClient.invalidateQueries({ queryKey: ['space', spaceId] });
      void queryClient.invalidateQueries({ queryKey: ['files'] });
      void queryClient.invalidateQueries({ queryKey: ['files-summary'] });
    }
  });
};

export interface SpaceProgressUpsertInput {
  topic: string;
  level: SpaceProgressLevel;
  section?: string;
  notes?: string;
  next_step?: string;
  topic_key?: string;
}

export interface SpaceProgressPatchInput {
  topic?: string;
  level?: SpaceProgressLevel;
  section?: string;
  notes?: string;
  next_step?: string;
}

export const useSpaceProgress = (
  spaceId: string | null | undefined,
  { enabled = true }: { enabled?: boolean } = {}
) => {
  const authenticated = useAuthStore(isAuthenticated);

  return useQuery<{ items: SpaceProgressItem[] }, ApiError>({
    queryKey: ['space-progress', spaceId],
    queryFn: () => apiRequest<{ items: SpaceProgressItem[] }>(`/api/spaces/${spaceId}/progress`),
    enabled: authenticated && enabled && Boolean(spaceId),
    staleTime: 20 * 1000,
    retry: (count, error) => error?.status !== 401 && error?.status !== 404 && count < 1
  });
};

export const useUpsertSpaceProgress = (spaceId: string) => {
  const queryClient = useQueryClient();

  return useMutation<SpaceProgressItem, ApiError, SpaceProgressUpsertInput>({
    mutationFn: (payload) =>
      apiRequest<SpaceProgressItem>(`/api/spaces/${spaceId}/progress`, {
        method: 'POST',
        body: payload
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['space-progress', spaceId] });
      void queryClient.invalidateQueries({ queryKey: ['space-memory', spaceId] });
    }
  });
};

export const useUpdateSpaceProgress = (spaceId: string) => {
  const queryClient = useQueryClient();

  return useMutation<SpaceProgressItem, ApiError, { progressId: string; patch: SpaceProgressPatchInput }>({
    mutationFn: ({ progressId, patch }) =>
      apiRequest<SpaceProgressItem>(`/api/spaces/${spaceId}/progress/${progressId}`, {
        method: 'PATCH',
        body: patch
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['space-progress', spaceId] });
      void queryClient.invalidateQueries({ queryKey: ['space-memory', spaceId] });
    }
  });
};

export const useDeleteSpaceProgress = (spaceId: string) => {
  const queryClient = useQueryClient();

  return useMutation<unknown, ApiError, string>({
    mutationFn: (progressId) =>
      apiRequest(`/api/spaces/${spaceId}/progress/${progressId}`, {
        method: 'DELETE'
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['space-progress', spaceId] });
      void queryClient.invalidateQueries({ queryKey: ['space-memory', spaceId] });
    }
  });
};

export const useClearSpaceProgress = (spaceId: string) => {
  const queryClient = useQueryClient();

  return useMutation<unknown, ApiError, void>({
    mutationFn: () =>
      apiRequest(`/api/spaces/${spaceId}/progress`, {
        method: 'DELETE'
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['space-progress', spaceId] });
      void queryClient.invalidateQueries({ queryKey: ['space-memory', spaceId] });
    }
  });
};
