import { useAuthStore } from '../store/useAuthStore';
import { useQuery } from '@tanstack/react-query';
import { apiRequest } from '../lib/api';

export const useModels = () => {
  const userId = useAuthStore((state) => state.user?.id);
  const status = useAuthStore((state) => state.status);
  return useQuery({
    queryKey: ['models', userId ?? 'guest'],
    queryFn: () => apiRequest('/api/chat/models'),
    enabled: status !== 'checking',
    staleTime: 60 * 1000,
    retry: 1
  });
};
