import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { apiRequest } from '../lib/api';
import { useAuthStore } from '../store/useAuthStore';

const isAuthenticated = (state) => state.status === 'authenticated' && Boolean(state.token);

export const useMemories = (options = {}) => {
  const authenticated = useAuthStore(isAuthenticated);
  const { spaceId, scope = 'all', enabled = true } = options;

  return useQuery({
    queryKey: ['memories', { spaceId, scope }],
    queryFn: () => {
      const params = new URLSearchParams();
      if (spaceId) params.append('space_id', spaceId);
      if (scope) params.append('scope', scope);
      const q = params.toString();
      return apiRequest(`/api/memory/${q ? `?${q}` : ''}`);
    },
    enabled: authenticated && enabled,
    staleTime: 30 * 1000,
    retry: (count, error) => error?.status !== 401 && count < 1
  });
};

export const useCreateMemory = () => {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ fact, category = 'preference', space_id = null, ttl_days = null, is_locked = true }) =>
      apiRequest('/api/memory/', {
        method: 'POST',
        body: { fact, category, space_id, ttl_days, is_locked }
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['memories'] });
      toast.success('Memory saved.');
    },
    onError: (error) => toast.error(error.message || 'Could not save memory.')
  });
};

export const useUpdateMemory = () => {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ id, fact, category, is_locked, space_id, promote_to_global }) =>
      apiRequest(`/api/memory/${id}`, {
        method: 'PATCH',
        body: { fact, category, is_locked, space_id, promote_to_global }
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['memories'] });
      toast.success('Memory updated.');
    },
    onError: (error) => toast.error(error.message || 'Could not update memory.')
  });
};

export const useDeleteMemory = () => {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (memoryId) =>
      apiRequest(`/api/memory/${memoryId}`, { method: 'DELETE' }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['memories'] });
      toast.success('Memory erased. Its original chat is unchanged.');
    },
    onError: (error) => toast.error(error.message || 'Could not remove memory.')
  });
};

export const useMemorySettings = (options = {}) => {
  const authenticated = useAuthStore(isAuthenticated);

  return useQuery({
    queryKey: ['memory-settings'],
    queryFn: () => apiRequest('/api/memory/settings'),
    enabled: authenticated && (options.enabled ?? true),
    staleTime: 60 * 1000
  });
};

export const useUpdateMemorySettings = () => {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ memory_enabled }) =>
      apiRequest('/api/memory/settings', {
        method: 'PATCH',
        body: { memory_enabled }
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['memory-settings'] });
      toast.success('Memory settings updated.');
    },
    onError: (error) => toast.error(error.message || 'Could not update settings.')
  });
};

export const useMemoryConflicts = (options = {}) => {
  const authenticated = useAuthStore(isAuthenticated);
  const { spaceId, scope, enabled = true } = options;

  return useQuery({
    queryKey: ['memory-conflicts', { spaceId: spaceId || null, scope: scope || null }],
    queryFn: () => {
      const params = new URLSearchParams();
      if (spaceId) params.append('space_id', spaceId);
      if (scope) params.append('scope', scope);
      const q = params.toString();
      return apiRequest(`/api/memory/conflicts${q ? `?${q}` : ''}`);
    },
    enabled: authenticated && enabled,
    staleTime: 30 * 1000
  });
};

export const useResolveMemoryConflict = () => {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ conflictId, action, lock_adopted = true }) =>
      apiRequest(`/api/memory/conflicts/${conflictId}/resolve`, {
        method: 'POST',
        body: { action, lock_adopted }
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['memory-conflicts'] });
      queryClient.invalidateQueries({ queryKey: ['memories'] });
      toast.success('Conflict resolved.');
    },
    onError: (error) => toast.error(error.message || 'Could not resolve conflict.')
  });
};
