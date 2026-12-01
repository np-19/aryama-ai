import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { apiRequest } from '../lib/api';
import { useAuthStore } from '../store/useAuthStore';

const isAuthenticated = (state) => state.status === 'authenticated' && Boolean(state.token);

export const useSessions = () => {
  const authenticated = useAuthStore(isAuthenticated);

  return useQuery({
    queryKey: ['sessions'],
    queryFn: () => apiRequest('/api/chat/sessions'),
    enabled: authenticated,
    staleTime: 30 * 1000,
    retry: (count, error) => error?.status !== 401 && count < 1
  });
};

export const useSessionDetail = (sessionId, options = {}) => {
  const { enabled = true } = options;
  return useQuery({
    queryKey: ['session', sessionId],
    queryFn: () => apiRequest(`/api/chat/sessions/${sessionId}`),
    enabled: Boolean(sessionId) && enabled, // Allow guest sessions too
    staleTime: 30 * 1000,
    retry: (count, error) =>
      error?.status !== 401 && error?.status !== 404 && count < 1
  });
};

export const useSearchSessions = (query) => {
  const authenticated = useAuthStore(isAuthenticated);
  const trimmed = query?.trim() || '';

  return useQuery({
    queryKey: ['sessions', 'search', trimmed],
    queryFn: () => apiRequest(`/api/chat/search?q=${encodeURIComponent(trimmed)}`),
    enabled: authenticated && trimmed.length >= 2,
    staleTime: 10 * 1000,
    retry: false
  });
};

export const useRenameSession = () => {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ sessionId, title }) =>
      apiRequest(`/api/chat/sessions/${sessionId}`, {
        method: 'PATCH',
        body: { title }
      }),
    onSuccess: (_, { sessionId }) => {
      queryClient.invalidateQueries({ queryKey: ['sessions'] });
      queryClient.invalidateQueries({ queryKey: ['spaces'] });
      queryClient.invalidateQueries({ queryKey: ['session', sessionId] });
    }
  });
};

export const useDeleteSession = () => {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (sessionId) =>
      apiRequest(`/api/chat/sessions/${sessionId}`, { method: 'DELETE' }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['sessions'] });
      queryClient.invalidateQueries({ queryKey: ['spaces'] });
      queryClient.invalidateQueries({ queryKey: ['space'] });
      queryClient.invalidateQueries({ queryKey: ['memories'] });
    }
  });
};

/** Turns a temporary chat into a saved one (history + memory learning). */
export const useSaveTemporaryChat = () => {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (sessionId) =>
      apiRequest(`/api/chat/sessions/${sessionId}/save`, { method: 'POST' }),
    onSuccess: (_data, sessionId) => {
      queryClient.invalidateQueries({ queryKey: ['sessions'] });
      queryClient.invalidateQueries({ queryKey: ['spaces'] });
      queryClient.invalidateQueries({ queryKey: ['space'] });
      queryClient.invalidateQueries({ queryKey: ['session', sessionId] });
    }
  });
};
