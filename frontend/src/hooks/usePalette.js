import { useLayoutEffect } from 'react';
import { useUIStore } from '../store/useUIStore';
import { applyPalettes } from '../lib/palette';

export const usePalette = () => {
  const blockPalette = useUIStore((state) => state.blockPalette);
  const appPalette = useUIStore((state) => state.appPalette);

  useLayoutEffect(() => {
    applyPalettes({ blockPalette, appPalette });
  }, [blockPalette, appPalette]);
};
