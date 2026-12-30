import { useEffect, useState } from 'react';
import { useAuthStore } from '../store/useAuthStore';
import { usePreferencesStore } from '../store/usePreferencesStore';

export const useAccountPreferences = (): void => {
  const accountId = useAuthStore((state) =>
    state.status === 'authenticated' ? state.user?.id : null
  );
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (!accountId) {
      usePreferencesStore.getState().restoreGuest();
      return undefined;
    }
    const controller = new AbortController();
    void usePreferencesStore.getState().load(accountId, controller.signal);
    return () => controller.abort();
  }, [accountId, retry]);

  useEffect(() => {
    const retryOnFocus = (): void => {
      if (usePreferencesStore.getState().status === 'error') setRetry((attempt) => attempt + 1);
    };
    window.addEventListener('focus', retryOnFocus);
    return () => window.removeEventListener('focus', retryOnFocus);
  }, []);
};
