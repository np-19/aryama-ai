import { useEffect, useState } from 'react';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import type { ChatMessage, ChatSession } from '../types/api';
import { ApiError, apiRequest } from '../lib/api';
import { usePendingDeletes } from '../lib/deleteWithUndo';
import { useAuthStore, type AuthState } from '../store/useAuthStore';

const isAuthenticated = (state: AuthState): boolean =>
  state.status === 'authenticated' && Boolean(state.token);

export interface SessionsListOptions {
  limit?: number | null;
  spaceId?: string | null;
  quickOnly?: boolean;
  enabled?: boolean;
}

export interface SessionsPage {
  items: ChatSession[];
  next_cursor?: string | null;
  [key: string]: unknown;
}

export interface SessionDetailResponse {
  session: ChatSession & { space_name?: string | null };
  messages: ChatMessage[];
}

export interface SessionSearchHit {
  session_id: string;
  title?: string;
  snippet?: string;
  space_id?: string | null;
  updated_at?: string;
  [key: string]: unknown;
}

const buildSessionsUrl = (
  path: string,
  {
    spaceId = null,
    quickOnly = false,
    limit = null,
    cursor = null
  }: {
    spaceId?: string | null;
    quickOnly?: boolean;
    limit?: number | null;
    cursor?: string | null;
  } = {}
): string => {
  const params = new URLSearchParams();
  if (limit) params.set('limit', String(limit));
  if (cursor) params.set('cursor', cursor);
  if (spaceId) params.set('space_id', spaceId);
  else if (quickOnly) params.set('quick_only', 'true');
  const qs = params.toString();
  return qs ? `${path}?${qs}` : path;
};

export const useSessions = (options: SessionsListOptions = {}) => {
  const authenticated = useAuthStore(isAuthenticated);
  const { limit = null, spaceId = null, quickOnly = false, enabled = true } = options;
  const scoped = Boolean(limit || spaceId || quickOnly);

  return useQuery<ChatSession[], ApiError>({
    queryKey: scoped ? ['sessions', 'list', { limit, spaceId, quickOnly }] : ['sessions'],
    queryFn: ({ signal }) =>
      apiRequest<ChatSession[]>(
        buildSessionsUrl('/api/chat/sessions', { limit, spaceId, quickOnly }),
        { signal }
      ),
    enabled: authenticated && enabled,
    staleTime: 30 * 1000,
    retry: (count, error) => error?.status !== 401 && count < 1
  });
};

export const useSessionsPreview = (options: SessionsListOptions = {}) => {
  const authenticated = useAuthStore(isAuthenticated);
  const { limit = 5, spaceId = null, quickOnly = false, enabled = true } = options;

  return useQuery<SessionsPage, ApiError>({
    queryKey: ['sessions', 'page-preview', { limit, spaceId, quickOnly }],
    queryFn: ({ signal }) =>
      apiRequest<SessionsPage>(
        buildSessionsUrl('/api/chat/sessions/page', { limit, spaceId, quickOnly }),
        { signal }
      ),
    enabled: authenticated && enabled,
    staleTime: 30 * 1000,
    retry: (count, error) => error?.status !== 401 && count < 1
  });
};

export const usePinnedSessions = (accountId: string | null | undefined, ids: string[]) =>
  useQuery<ChatSession[], ApiError>({
    queryKey: ['sessions', 'pinned', accountId, ids],
    queryFn: async ({ signal }) => {
      const requests: Array<Promise<ChatSession[]>> = [];
      for (let offset = 0; offset < ids.length; offset += 50) {
        const params = new URLSearchParams();
        for (const id of ids.slice(offset, offset + 50)) params.append('ids', id);
        requests.push(apiRequest<ChatSession[]>(`/api/chat/sessions?${params}`, { signal }));
      }
      return (await Promise.all(requests)).flat();
    },
    enabled: Boolean(accountId && ids.length),
    placeholderData: (previous) => previous,
    staleTime: 30 * 1000,
    retry: (count, error) => error?.status !== 401 && count < 1
  });

export const useInfiniteSessions = (options: SessionsListOptions = {}) => {
  const authenticated = useAuthStore(isAuthenticated);
  const { limit = 25, spaceId = null, quickOnly = false, enabled = true } = options;

  return useInfiniteQuery<SessionsPage, ApiError>({
    queryKey: ['sessions', 'infinite', { limit, spaceId, quickOnly }],
    queryFn: ({ pageParam }) =>
      apiRequest<SessionsPage>(
        buildSessionsUrl('/api/chat/sessions/page', {
          limit,
          cursor: (pageParam as string | null) || null,
          spaceId,
          quickOnly
        })
      ),
    initialPageParam: null as string | null,
    getNextPageParam: (lastPage) => lastPage?.next_cursor || undefined,
    enabled: authenticated && enabled,
    staleTime: 30 * 1000,
    retry: (count, error) => error?.status !== 401 && count < 1
  });
};

export const useSessionDetail = (
  sessionId: string | null | undefined,
  options: { enabled?: boolean } = {}
) => {
  const { enabled = true } = options;
  const isPendingDelete = usePendingDeletes((state) =>
    Boolean(sessionId && state.ids.has(sessionId))
  );
  return useQuery<SessionDetailResponse, ApiError>({
    queryKey: ['session', sessionId],
    queryFn: () => apiRequest<SessionDetailResponse>(`/api/chat/sessions/${sessionId}`),
    enabled: Boolean(sessionId) && enabled && !isPendingDelete, // Allow guest sessions too
    staleTime: 30 * 1000,
    retry: (count, error) =>
      error?.status !== 401 && error?.status !== 404 && count < 1
  });
};

export interface SearchSessionsOptions {
  spaceId?: string | null;
  quickOnly?: boolean;
  limit?: number;
  minLength?: number;
}

export const useSearchSessions = (
  query: string,
  options: string | SearchSessionsOptions = {}
) => {
  const authenticated = useAuthStore(isAuthenticated);
  const trimmed = query?.trim() || '';
  const spaceId = typeof options === 'string' ? options : options?.spaceId || null;
  const quickOnly = typeof options === 'object' && Boolean(options?.quickOnly);
  const limit = typeof options === 'object' && options?.limit ? options.limit : 10;
  const minLength = typeof options === 'object' && options?.minLength ? options.minLength : 2;

  return useQuery<SessionSearchHit[], ApiError>({
    queryKey: ['sessions', 'search', trimmed, spaceId, quickOnly, limit],
    queryFn: () => {
      const params = new URLSearchParams({ q: trimmed, limit: String(limit) });
      if (spaceId) params.set('space_id', spaceId);
      else if (quickOnly) params.set('quick_only', 'true');
      return apiRequest<SessionSearchHit[]>(`/api/chat/search?${params.toString()}`);
    },
    enabled: authenticated && trimmed.length >= minLength,
    staleTime: 10 * 1000,
    retry: false
  });
};

/**
 * Shared debounced hybrid search + 1-character title filter for a Space or Quick Chat list.
 */
export const useFilteredChatSearch = <T extends { title?: string | null }>(
  sessions: T[],
  search: string,
  scope: SearchSessionsOptions = {}
) => {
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

  return useMutation<ChatSession, ApiError, { sessionId: string; title: string }>({
    mutationFn: ({ sessionId, title }) =>
      apiRequest<ChatSession>(`/api/chat/sessions/${sessionId}`, {
        method: 'PATCH',
        body: { title }
      }),
    onSuccess: (_, { sessionId }) => {
      void queryClient.invalidateQueries({ queryKey: ['sessions'] });
      void queryClient.invalidateQueries({ queryKey: ['spaces'] });
      void queryClient.invalidateQueries({ queryKey: ['space'] });
      void queryClient.invalidateQueries({ queryKey: ['session', sessionId] });
    }
  });
};

export const useDeleteSession = () => {
  const queryClient = useQueryClient();

  return useMutation<unknown, ApiError, string>({
    mutationFn: (sessionId) =>
      apiRequest(`/api/chat/sessions/${sessionId}`, { method: 'DELETE', keepalive: true }),
    onSuccess: (_, sessionId) => {
      queryClient.removeQueries({ queryKey: ['session', sessionId] });
      void queryClient.invalidateQueries({ queryKey: ['sessions'] });
      void queryClient.invalidateQueries({ queryKey: ['spaces'] });
      void queryClient.invalidateQueries({ queryKey: ['space'] });
      void queryClient.invalidateQueries({ queryKey: ['memories'] });
      void queryClient.invalidateQueries({ queryKey: ['space-progress'] });
      void queryClient.invalidateQueries({ queryKey: ['space-memory'] });
    }
  });
};

/** Switches a chat to the branch a version of a prompt or reply is on. */
export const useShowVersion = () => {
  const queryClient = useQueryClient();

  return useMutation<{ messages: ChatMessage[] }, ApiError, { sessionId: string; messageId: string }>({
    mutationFn: async ({ sessionId, messageId }) => {
      // A refetch already on its way would put the old branch back.
      await queryClient.cancelQueries({ queryKey: ['session', sessionId] });
      return apiRequest<{ messages: ChatMessage[] }>(
        `/api/chat/sessions/${sessionId}/versions/${messageId}`,
        { method: 'POST' }
      );
    },
    onSuccess: ({ messages }, { sessionId }) => {
      queryClient.setQueryData<SessionDetailResponse | undefined>(
        ['session', sessionId],
        (old) => (old ? { ...old, messages } : old)
      );
      // Which matches are on a hidden version has changed.
      void queryClient.invalidateQueries({ queryKey: ['sessions', 'search'] });
    },
    onError: (error, { sessionId }) => {
      toast.error(error.message || 'Could not switch versions.');
      void queryClient.invalidateQueries({ queryKey: ['session', sessionId] });
    }
  });
};
