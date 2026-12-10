import { useQuery } from '@tanstack/react-query';
import { apiRequest } from '../lib/api';
import { useAuthStore } from '../store/useAuthStore';

const isAuthenticated = (state) => state.status === 'authenticated' && Boolean(state.token);

export const useAccountUsage = () => {
  const authenticated = useAuthStore(isAuthenticated);

  return useQuery({
    queryKey: ['usage'],
    queryFn: () => apiRequest('/api/chat/usage'),
    enabled: authenticated,
    staleTime: 15 * 1000,
    retry: (count, error) => error?.status !== 401 && count < 1
  });
};
