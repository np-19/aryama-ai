import { useQuery } from '@tanstack/react-query';
import { apiRequest } from '../lib/api';

export const useModels = () => {
  return useQuery({
    queryKey: ['models'],
    queryFn: () => apiRequest('/api/chat/models'),
    staleTime: 60 * 1000,
    retry: 1
  });
};
