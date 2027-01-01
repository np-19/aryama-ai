import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, apiRequest } from '../lib/api';
import { useAuthStore, type AuthState } from '../store/useAuthStore';
import type { ExternalConnection, GitHubRepoItem } from '../types/api';

const isAuthenticated = (state: AuthState): boolean =>
  state.status === 'authenticated' && Boolean(state.token);

export interface ConnectionsResponse {
  connections: ExternalConnection[];
  github_app_configured: boolean;
  github_app_install_url: string | null;
}

export interface GitHubReposResponse {
  connection_id: string | null;
  account_login: string | null;
  repos: GitHubRepoItem[];
}

export const useConnections = (enabled = true) => {
  const authenticated = useAuthStore(isAuthenticated);

  return useQuery<ConnectionsResponse, ApiError>({
    queryKey: ['connections'],
    queryFn: async () => {
      const raw = await apiRequest<Partial<ConnectionsResponse>>('/api/connections');
      return {
        connections: Array.isArray(raw?.connections) ? raw.connections : [],
        github_app_configured: Boolean(raw?.github_app_configured),
        github_app_install_url: typeof raw?.github_app_install_url === 'string' ? raw.github_app_install_url : null,
      };
    },
    enabled: authenticated && enabled,
    staleTime: 30 * 1000,
    retry: (count, error) => error?.status !== 401 && count < 1,
  });
};

export const useStartGitHubConnect = () =>
  useMutation<{ url: string; state: string }, ApiError, { return_to?: string; mode?: 'oauth' | 'install' }>({
    mutationFn: (payload) =>
      apiRequest<{ url: string; state: string }>('/api/connections/github/start', {
        method: 'POST',
        body: payload,
      }),
  });

export const useDisconnectConnection = () => {
  const queryClient = useQueryClient();

  return useMutation<unknown, ApiError, { id: string; purge?: boolean }>({
    mutationFn: ({ id, purge }) =>
      apiRequest(`/api/connections/${id}${purge ? '?purge=true' : ''}`, {
        method: 'DELETE',
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['connections'] });
      void queryClient.invalidateQueries({ queryKey: ['github-repos'] });
      void queryClient.invalidateQueries({ queryKey: ['space'] });
    },
  });
};

export const useGitHubRepos = (enabled = true) => {
  const authenticated = useAuthStore(isAuthenticated);

  return useQuery<GitHubReposResponse, ApiError>({
    queryKey: ['github-repos'],
    queryFn: async () => {
      const raw = await apiRequest<Partial<GitHubReposResponse>>('/api/connections/github/repos');
      return {
        connection_id: typeof raw?.connection_id === 'string' ? raw.connection_id : null,
        account_login: typeof raw?.account_login === 'string' ? raw.account_login : null,
        repos: Array.isArray(raw?.repos) ? raw.repos : [],
      };
    },
    enabled: authenticated && enabled,
    staleTime: 30 * 1000,
  });
};

export const useGitHubBranches = (owner: string | null, repo: string | null, installationId?: string | null) => {
  const authenticated = useAuthStore(isAuthenticated);

  return useQuery<{ branches: Array<{ name: string; sha: string }> }, ApiError>({
    queryKey: ['github-branches', owner, repo, installationId ?? null],
    queryFn: () => {
      const qs = installationId ? `?installation_id=${encodeURIComponent(installationId)}` : '';
      return apiRequest<{ branches: Array<{ name: string; sha: string }> }>(
        `/api/connections/github/repos/${encodeURIComponent(owner!)}/${encodeURIComponent(repo!)}/branches${qs}`,
      );
    },
    enabled: authenticated && Boolean(owner && repo),
    staleTime: 60 * 1000,
  });
};
