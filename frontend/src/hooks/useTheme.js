import { useEffect, useState } from 'react';
import { useUIStore } from '../store/useUIStore';
import { applyTheme } from '../lib/theme';

export const useTheme = () => {
  const themeMode = useUIStore((state) => state.themeMode);
  const [resolvedTheme, setResolvedTheme] = useState(() => applyTheme(themeMode));

  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const sync = () => setResolvedTheme(applyTheme(themeMode));

    sync();
    if (themeMode === 'system') {
      media.addEventListener('change', sync);
      return () => media.removeEventListener('change', sync);
    }
    return undefined;
  }, [themeMode]);

  return resolvedTheme;
};
