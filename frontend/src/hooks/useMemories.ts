import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import type { MemoryConflict, MemoryItem } from '../types/api';
import { ApiError, apiRequest } from '../lib/api';
import { useAuthStore, type AuthState } from '../store/useAuthStore';

const isAuthenticated = (state: AuthState): boolean =>
  state.status === 'authenticated' && Boolean(state.token);

export interface UseMemoriesOptions {
  spaceId?: string | null;
  scope?: string;
  enabled?: boolean;
}

export const useMemories = (options: UseMemoriesOptions = {}) => {
  const authenticated = useAuthStore(isAuthenticated);
  const { spaceId, scope = 'all', enabled = true } = options;

  return useQuery<MemoryItem[], ApiError>({
    queryKey: ['memories', { spaceId, scope }],
    queryFn: () => {
      const params = new URLSearchParams();
      if (spaceId) params.append('space_id', spaceId);
      if (scope) params.append('scope', scope);
      const q = params.toString();
      return apiRequest<MemoryItem[]>(`/api/memory/${q ? `?${q}` : ''}`);
    },
    enabled: authenticated && enabled,
    staleTime: 30 * 1000,
    retry: (count, error) => error?.status !== 401 && count < 1
  });
};

export interface CreateMemoryInput {
  fact: string;
  category?: string;
  space_id?: string | null;
  ttl_days?: number | null;
  is_locked?: boolean;
}

export const useCreateMemory = () => {
  const queryClient = useQueryClient();

  return useMutation<{ status?: string; [key: string]: unknown }, ApiError, CreateMemoryInput>({
    mutationFn: ({
      fact,
      category = 'preference',
      space_id = null,
      ttl_days = null,
      is_locked = true
    }) =>
      apiRequest('/api/memory/', {
        method: 'POST',
        body: { fact, category, space_id, ttl_days, is_locked }
      }),
    onSuccess: (result) => {
      void queryClient.invalidateQueries({ queryKey: ['memories'] });
      void queryClient.invalidateQueries({ queryKey: ['memory-conflicts'] });
      if (result?.status === 'CONFLICT_PENDING') toast.info('Review this fact in Conflicts.');
      else toast.success('Memory saved.');
    },
    onError: (error) => toast.error(error.message || 'Could not save memory.')
  });
};

export interface UpdateMemoryInput {
  id: string;
  fact?: string;
  category?: string;
  is_locked?: boolean;
  space_id?: string | null;
  promote_to_global?: boolean;
}

export const useUpdateMemory = () => {
  const queryClient = useQueryClient();

  return useMutation<MemoryItem, ApiError, UpdateMemoryInput>({
    mutationFn: ({ id, fact, category, is_locked, space_id, promote_to_global }) =>
      apiRequest<MemoryItem>(`/api/memory/${id}`, {
        method: 'PATCH',
        body: { fact, category, is_locked, space_id, promote_to_global }
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['memories'] });
      toast.success('Memory updated.');
    },
    onError: (error) => toast.error(error.message || 'Could not update memory.')
  });
};

export const useDeleteMemory = () => {
  const queryClient = useQueryClient();

  return useMutation<unknown, ApiError, { id: string; everywhere?: boolean }>({
    mutationFn: ({ id, everywhere }) =>
      apiRequest(`/api/memory/${id}?everywhere=${Boolean(everywhere)}`, { method: 'DELETE' }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['memories'] });
      void queryClient.invalidateQueries({ queryKey: ['memory-conflicts'] });
      void queryClient.invalidateQueries({ queryKey: ['space-memory'] });
    }
  });
};

export interface MemorySettings {
  memory_enabled?: boolean;
  memory_learning?: boolean;
  memory_history?: boolean;
  memory_share?: boolean;
  [key: string]: unknown;
}

export const useMemorySettings = (options: { enabled?: boolean } = {}) => {
  const authenticated = useAuthStore(isAuthenticated);

  return useQuery<MemorySettings, ApiError>({
    queryKey: ['memory-settings'],
    queryFn: () => apiRequest<MemorySettings>('/api/memory/settings'),
    enabled: authenticated && (options.enabled ?? true),
    staleTime: 60 * 1000
  });
};

export const useUpdateMemorySettings = () => {
  const queryClient = useQueryClient();

  return useMutation<MemorySettings, ApiError, Partial<MemorySettings>>({
    mutationFn: (changes) =>
      apiRequest<MemorySettings>('/api/memory/settings', {
        method: 'PATCH',
        body: changes
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['memory-settings'] });
      toast.success('Memory settings updated.');
    },
    onError: (error) => toast.error(error.message || 'Could not update settings.')
  });
};

export interface UseMemoryConflictsOptions {
  spaceId?: string | null;
  scope?: string | null;
  enabled?: boolean;
}

export const useMemoryConflicts = (options: UseMemoryConflictsOptions = {}) => {
  const authenticated = useAuthStore(isAuthenticated);
  const { spaceId, scope, enabled = true } = options;

  return useQuery<MemoryConflict[], ApiError>({
    queryKey: ['memory-conflicts', { spaceId: spaceId || null, scope: scope || null }],
    queryFn: () => {
      const params = new URLSearchParams();
      if (spaceId) params.append('space_id', spaceId);
      if (scope) params.append('scope', scope);
      const q = params.toString();
      return apiRequest<MemoryConflict[]>(`/api/memory/conflicts${q ? `?${q}` : ''}`);
    },
    enabled: authenticated && enabled,
    staleTime: 30 * 1000
  });
};

export const useResolveMemoryConflict = () => {
  const queryClient = useQueryClient();

  return useMutation<
    unknown,
    ApiError,
    { conflictId: string; action: string; lock_adopted?: boolean }
  >({
    mutationFn: ({ conflictId, action, lock_adopted = true }) =>
      apiRequest(`/api/memory/conflicts/${conflictId}/resolve`, {
        method: 'POST',
        body: { action, lock_adopted }
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['memory-conflicts'] });
      void queryClient.invalidateQueries({ queryKey: ['memories'] });
      toast.success('Conflict resolved.');
    },
    onError: (error) => toast.error(error.message || 'Could not resolve conflict.')
  });
};

export const useMemoryActions = () => {
  const queryClient = useQueryClient();
  const clear = useMutation<unknown, ApiError, void>({
    mutationFn: () => apiRequest('/api/memory/all?confirm=clear', { method: 'DELETE' }),
    onSuccess: () => {
      for (const key of ['memories', 'memory-conflicts', 'space-memory']) {
        void queryClient.invalidateQueries({ queryKey: [key] });
      }
      toast.success('Memory cleared.');
    },
    onError: () => toast.error('Could not clear memory.')
  });
  const download = useMutation<MemoryItem[], ApiError, void>({
    mutationFn: () => apiRequest<MemoryItem[]>('/api/memory/?scope=all'),
    onSuccess: (facts) => {
      const url = URL.createObjectURL(
        new Blob([JSON.stringify(facts, null, 2)], { type: 'application/json' })
      );
      const a = document.createElement('a');
      a.href = url;
      a.download = 'aryama-memory.json';
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    },
    onError: () => toast.error('Could not export memory.')
  });
  return { clear, download };
};

export interface SpaceMemoryData {
  mode?: 'default' | 'space' | 'off';
  [key: string]: unknown;
}

export const useSpaceMemory = (id: string | undefined) => {
  const queryClient = useQueryClient();
  const path = `/api/memory/spaces/${id}`;
  const queryKey = ['space-memory', id] as const;
  const query = useQuery<SpaceMemoryData, ApiError>({
    queryKey,
    queryFn: () => apiRequest<SpaceMemoryData>(path)
  });
  const update = useMutation<SpaceMemoryData, ApiError, 'default' | 'space' | 'off'>({
    mutationFn: (mode) => apiRequest<SpaceMemoryData>(path, { method: 'PATCH', body: { mode } }),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey }),
    onError: () => toast.error('Could not update Space memory.')
  });
  return { query, update };
};
