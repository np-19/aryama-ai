import { useLayoutEffect } from 'react';
import { useUIStore } from '../store/useUIStore';
import { applyPalettes } from '../lib/palette';

export const usePalette = (): void => {
  const appPalette = useUIStore((state) => state.appPalette);
  const accent = useUIStore((state) => state.accent);
  const textSize = useUIStore((state) => state.textSize);

  useLayoutEffect(() => {
    applyPalettes({ appPalette, accent, textSize });
  }, [appPalette, accent, textSize]);
};
