import { useEffect, useState } from 'react';
import { useUIStore } from '../store/useUIStore';
import { applyTheme, type ResolvedTheme } from '../lib/theme';

export const useTheme = (): ResolvedTheme => {
  const themeMode = useUIStore((state) => state.themeMode);
  const [resolvedTheme, setResolvedTheme] = useState<ResolvedTheme>(() => applyTheme(themeMode));

  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const sync = (): void => setResolvedTheme(applyTheme(themeMode));

    sync();
    if (themeMode === 'system') {
      media.addEventListener('change', sync);
      return () => media.removeEventListener('change', sync);
    }
    return undefined;
  }, [themeMode]);

  return resolvedTheme;
};
