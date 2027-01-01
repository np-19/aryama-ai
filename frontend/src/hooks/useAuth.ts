import { useCallback, useEffect } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import type { AuthResponse, User } from '../types/api';
import { ApiError, apiRequest, getGuestSessionId, clearGuestSessionId } from '../lib/api';
import { useAuthStore } from '../store/useAuthStore';

export interface AuthCredentials {
  email: string;
  password: string;
  name?: string;
  guest_session_id?: string | null;
}

export const useAuthBootstrap = (): void => {
  const queryClient = useQueryClient();
  const token = useAuthStore((state) => state.token);
  const setUser = useAuthStore((state) => state.setUser);
  const setStatus = useAuthStore((state) => state.setStatus);
  const logout = useAuthStore((state) => state.logout);

  const query = useQuery<User, ApiError>({
    queryKey: ['auth', 'me'],
    queryFn: ({ signal }) => apiRequest<User>('/api/auth/me', { signal }),
    enabled: Boolean(token),
    retry: false,
    staleTime: 5 * 60 * 1000
  });

  useEffect(() => {
    if (query.data) setUser(query.data);
  }, [query.data, setUser]);

  useEffect(() => {
    if (!token || !query.isError) return;
    if (query.error?.status !== 401) {
      setStatus('authenticated');
    }
  }, [token, query.isError, query.error, setStatus]);

  useEffect(() => {
    const handleUnauthorized = (): void => {
      if (!useAuthStore.getState().token) return;
      logout();
      queryClient.clear();
      toast.error('You were signed out. Sign in again to continue.');
    };
    window.addEventListener('bench:unauthorized', handleUnauthorized);
    return () => window.removeEventListener('bench:unauthorized', handleUnauthorized);
  }, [logout, queryClient]);
};

export const useLogin = () => {
  const setSession = useAuthStore((state) => state.setSession);
  const queryClient = useQueryClient();

  return useMutation<AuthResponse, ApiError, AuthCredentials>({
    mutationFn: (credentials) => {
      const guestSessionId =
        credentials.guest_session_id ||
        (typeof sessionStorage !== 'undefined'
          ? sessionStorage.getItem('bench.claimSessionId')
          : null) ||
        getGuestSessionId();

      return apiRequest<AuthResponse>('/api/auth/login', {
        method: 'POST',
        body: {
          ...credentials,
          guest_session_id: guestSessionId || undefined
        },
        handleUnauthorized: false
      });
    },
    onSuccess: (data) => {
      const token = data?.access_token || data?.accessToken || '';
      queryClient.removeQueries();
      setSession({ token, user: data?.user ?? null });
      if (data?.claimed_session_id) {
        clearGuestSessionId();
        try {
          sessionStorage.removeItem('bench.claimSessionId');
        } catch {
          /* ignore */
        }
      }
      void queryClient.invalidateQueries();
    }
  });
};

export const useRegister = () => {
  const setSession = useAuthStore((state) => state.setSession);
  const queryClient = useQueryClient();

  return useMutation<AuthResponse, ApiError, AuthCredentials>({
    mutationFn: (credentials) => {
      const guestSessionId =
        credentials.guest_session_id ||
        (typeof sessionStorage !== 'undefined'
          ? sessionStorage.getItem('bench.claimSessionId')
          : null) ||
        getGuestSessionId();

      return apiRequest<AuthResponse>('/api/auth/register', {
        method: 'POST',
        body: {
          ...credentials,
          guest_session_id: guestSessionId || undefined
        },
        handleUnauthorized: false
      });
    },
    onSuccess: (data) => {
      const token = data?.access_token || data?.accessToken || '';
      queryClient.removeQueries();
      setSession({ token, user: data?.user ?? null });
      if (data?.claimed_session_id) {
        clearGuestSessionId();
        try {
          sessionStorage.removeItem('bench.claimSessionId');
        } catch {
          /* ignore */
        }
      }
      void queryClient.invalidateQueries();
    }
  });
};

export const useLogout = (): (() => void) => {
  const logout = useAuthStore((state) => state.logout);
  const queryClient = useQueryClient();

  return useCallback(() => {
    apiRequest('/api/auth/logout', { method: 'POST', handleUnauthorized: false }).catch(() => {});
    logout();
    queryClient.clear();
  }, [logout, queryClient]);
};
