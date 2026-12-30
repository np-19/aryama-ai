import { useQuery } from '@tanstack/react-query';
import { ApiError, apiRequest } from '../lib/api';
import { useAuthStore, type AuthState } from '../store/useAuthStore';

const isAuthenticated = (state: AuthState): boolean =>
  state.status === 'authenticated' && Boolean(state.token);

export interface AccountUsageData {
  [key: string]: unknown;
}

export const useAccountUsage = () => {
  const authenticated = useAuthStore(isAuthenticated);

  return useQuery<AccountUsageData, ApiError>({
    queryKey: ['usage'],
    queryFn: () => apiRequest<AccountUsageData>('/api/chat/usage'),
    enabled: authenticated,
    staleTime: 15 * 1000,
    retry: (count, error) => error?.status !== 401 && count < 1
  });
};
