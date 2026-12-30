import { useQuery } from '@tanstack/react-query';
import type { ModelSpec } from '../types/api';
import { useAuthStore } from '../store/useAuthStore';
import { ApiError, apiRequest } from '../lib/api';

export const useModels = () => {
  const userId = useAuthStore((state) => state.user?.id);
  const status = useAuthStore((state) => state.status);
  return useQuery<ModelSpec[], ApiError>({
    queryKey: ['models', userId ?? 'guest'],
    queryFn: () => apiRequest<ModelSpec[]>('/api/chat/models'),
    enabled: status !== 'checking',
    staleTime: 60 * 1000,
    retry: 1
  });
};
