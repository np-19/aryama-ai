import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { apiRequest } from '../lib/api';
import { useAuthStore } from '../store/useAuthStore';

const isAuthenticated = (state) => state.status === 'authenticated' && Boolean(state.token);

export const useSpaces = () => {
  const authenticated = useAuthStore(isAuthenticated);

  return useQuery({
    queryKey: ['spaces'],
    queryFn: () => apiRequest('/api/spaces'),
    enabled: authenticated,
    staleTime: 30 * 1000,
    retry: (count, error) => error?.status !== 401 && count < 1
  });
};

export const useSpaceDetail = (spaceId) => {
  const authenticated = useAuthStore(isAuthenticated);

  return useQuery({
    queryKey: ['space', spaceId],
    queryFn: () => apiRequest(`/api/spaces/${spaceId}`),
    enabled: authenticated && Boolean(spaceId),
    staleTime: 20 * 1000,
    retry: (count, error) => error?.status !== 401 && error?.status !== 404 && count < 1
  });
};

export const useCreateSpace = () => {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ name, description = '', system_instruction = '' }) =>
      apiRequest('/api/spaces', {
        method: 'POST',
        body: { name, description, system_instruction }
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['spaces'] });
    }
  });
};

export const useUpdateSpace = (spaceId) => {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (payload) =>
      apiRequest(`/api/spaces/${spaceId}`, {
        method: 'PATCH',
        body: payload
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['spaces'] });
      queryClient.invalidateQueries({ queryKey: ['space', spaceId] });
      queryClient.invalidateQueries({ queryKey: ['sessions'] });
    }
  });
};

export const useDeleteSpace = () => {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (spaceId) =>
      apiRequest(`/api/spaces/${spaceId}`, { method: 'DELETE' }),
    onSuccess: (_, spaceId) => {
      queryClient.invalidateQueries({ queryKey: ['spaces'] });
      queryClient.invalidateQueries({ queryKey: ['sessions'] });
      queryClient.removeQueries({ queryKey: ['space', spaceId] });
    }
  });
};

export const useUploadSpaceFile = (spaceId) => {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (filesOrFile) => {
      const list = Array.isArray(filesOrFile) ? filesOrFile : [filesOrFile];
      const form = new FormData();
      list.filter(Boolean).forEach((f) => form.append('files', f));
      return apiRequest(`/api/spaces/${spaceId}/files`, {
        method: 'POST',
        body: form
      });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['spaces'] });
      queryClient.invalidateQueries({ queryKey: ['space', spaceId] });
    }
  });
};

export const useDeleteSpaceFile = (spaceId) => {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (documentId) =>
      apiRequest(`/api/spaces/${spaceId}/files/${documentId}`, {
        method: 'DELETE'
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['spaces'] });
      queryClient.invalidateQueries({ queryKey: ['space', spaceId] });
    }
  });
};
