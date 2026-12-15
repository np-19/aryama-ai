import { useEffect, useState } from 'react';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { apiRequest } from '../lib/api';
import { usePendingDeletes } from '../lib/deleteWithUndo';
import { useAuthStore } from '../store/useAuthStore';

const isAuthenticated = (state) => state.status === 'authenticated' && Boolean(state.token);

const buildSessionsUrl = (path, { spaceId = null, quickOnly = false, limit = null, cursor = null } = {}) => {
  const params = new URLSearchParams();
  if (limit) params.set('limit', String(limit));
  if (cursor) params.set('cursor', cursor);
  if (spaceId) params.set('space_id', spaceId);
  else if (quickOnly) params.set('quick_only', 'true');
  const qs = params.toString();
  return qs ? `${path}?${qs}` : path;
};

export const useSessions = (options = {}) => {
  const authenticated = useAuthStore(isAuthenticated);
  const { limit = null, spaceId = null, quickOnly = false, enabled = true } = options;
  const scoped = Boolean(limit || spaceId || quickOnly);

  return useQuery({
    queryKey: scoped ? ['sessions', 'list', { limit, spaceId, quickOnly }] : ['sessions'],
    queryFn: () => apiRequest(buildSessionsUrl('/api/chat/sessions', { limit, spaceId, quickOnly })),
    enabled: authenticated && enabled,
    staleTime: 30 * 1000,
    retry: (count, error) => error?.status !== 401 && count < 1
  });
};

export const useSessionsPreview = (options = {}) => {
  const authenticated = useAuthStore(isAuthenticated);
  const { limit = 5, spaceId = null, quickOnly = false, enabled = true } = options;

  return useQuery({
    queryKey: ['sessions', 'page-preview', { limit, spaceId, quickOnly }],
    queryFn: () => apiRequest(buildSessionsUrl('/api/chat/sessions/page', { limit, spaceId, quickOnly })),
    enabled: authenticated && enabled,
    staleTime: 30 * 1000,
    retry: (count, error) => error?.status !== 401 && count < 1
  });
};

export const usePinnedSessions = (accountId, ids) =>
  useQuery({
    queryKey: ['sessions', 'pinned', accountId, ids],
    queryFn: async ({ signal }) => {
      const requests = [];
      for (let offset = 0; offset < ids.length; offset += 50) {
        const params = new URLSearchParams();
        for (const id of ids.slice(offset, offset + 50)) params.append('ids', id);
        requests.push(apiRequest(`/api/chat/sessions?${params}`, { signal }));
      }
      return (await Promise.all(requests)).flat();
    },
    enabled: Boolean(accountId && ids.length),
    placeholderData: (previous) => previous,
    staleTime: 30 * 1000,
    retry: (count, error) => error?.status !== 401 && count < 1
  });

export const useInfiniteSessions = (options = {}) => {
  const authenticated = useAuthStore(isAuthenticated);
  const { limit = 25, spaceId = null, quickOnly = false, enabled = true } = options;

  return useInfiniteQuery({
    queryKey: ['sessions', 'infinite', { limit, spaceId, quickOnly }],
    queryFn: ({ pageParam }) =>
      apiRequest(
        buildSessionsUrl('/api/chat/sessions/page', {
          limit,
          cursor: pageParam || null,
          spaceId,
          quickOnly
        })
      ),
    initialPageParam: null,
    getNextPageParam: (lastPage) => lastPage?.next_cursor || undefined,
    enabled: authenticated && enabled,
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

export const useSearchSessions = (query, options = {}) => {
  const authenticated = useAuthStore(isAuthenticated);
  const trimmed = query?.trim() || '';
  const spaceId = typeof options === 'string' ? options : (options?.spaceId || null);
  const quickOnly = typeof options === 'object' && Boolean(options?.quickOnly);
  const limit = typeof options === 'object' && options?.limit ? options.limit : 10;
  const minLength = typeof options === 'object' && options?.minLength ? options.minLength : 2;

  return useQuery({
    queryKey: ['sessions', 'search', trimmed, spaceId, quickOnly, limit],
    queryFn: () => {
      const params = new URLSearchParams({ q: trimmed, limit: String(limit) });
      if (spaceId) params.set('space_id', spaceId);
      else if (quickOnly) params.set('quick_only', 'true');
      return apiRequest(`/api/chat/search?${params.toString()}`);
    },
    enabled: authenticated && trimmed.length >= minLength,
    staleTime: 10 * 1000,
    retry: false
  });
};

/**
 * Shared debounced hybrid search + 1-character title filter for a Space or Quick Chat list.
 */
export const useFilteredChatSearch = (sessions, search, scope = {}) => {
  const [debounced, setDebounced] = useState('');
  const pendingDeletes = usePendingDeletes((state) => state.ids);
  const term = search.trim();

  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(term), 250);
    return () => window.clearTimeout(timer);
  }, [term]);

  const minLength = scope?.minLength ?? 2;
  const isHybrid = term.length >= minLength;
  const searchQuery = useSearchSessions(isHybrid ? debounced : '', scope);
  const results = (searchQuery.data || []).filter((hit) => !pendingDeletes.has(hit.session_id));
  const lowered = term.toLowerCase();
  const localMatches = lowered
    ? sessions.filter((chat) => (chat.title || 'Untitled chat').toLowerCase().includes(lowered))
    : sessions;

  return {
    term,
    isHybrid,
    isPending: isHybrid && (debounced !== term || searchQuery.isPending),
    isError: searchQuery.isError,
    results,
    localMatches
  };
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
      queryClient.invalidateQueries({ queryKey: ['space'] });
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

/** Switches a chat to the branch a version of a prompt or reply is on. */
/** Has the model fix a visual that failed, and puts the corrected reply in place. */
export const useShowVersion = () => {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({ sessionId, messageId }) => {
      // A refetch already on its way would put the old branch back.
      await queryClient.cancelQueries({ queryKey: ['session', sessionId] });
      return apiRequest(`/api/chat/sessions/${sessionId}/versions/${messageId}`, { method: 'POST' });
    },
    onSuccess: ({ messages }, { sessionId }) => {
      queryClient.setQueryData(['session', sessionId], (old) => (old ? { ...old, messages } : old));
      // Which matches are on a hidden version has changed.
      queryClient.invalidateQueries({ queryKey: ['sessions', 'search'] });
    },
    onError: (error, { sessionId }) => {
      toast.error(error.message || 'Could not switch versions.');
      queryClient.invalidateQueries({ queryKey: ['session', sessionId] });
    }
  });
};
