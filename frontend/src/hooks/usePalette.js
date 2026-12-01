import { useLayoutEffect } from 'react';
import { useUIStore } from '../store/useUIStore';
import { applyPalettes } from '../lib/palette';

export const usePalette = () => {
  const blockPalette = useUIStore((state) => state.blockPalette);
  const appPalette = useUIStore((state) => state.appPalette);
  const accent = useUIStore((state) => state.accent);
  const textSize = useUIStore((state) => state.textSize);

  useLayoutEffect(() => {
    applyPalettes({ blockPalette, appPalette, accent, textSize });
  }, [blockPalette, appPalette, accent, textSize]);
};
