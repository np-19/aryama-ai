import { useLayoutEffect } from 'react';
import { useUIStore } from '../store/useUIStore';
import { applyPalettes } from '../lib/palette';

export const usePalette = (): void => {
  const textSize = useUIStore((state) => state.textSize);

  useLayoutEffect(() => {
    applyPalettes({ textSize });
  }, [textSize]);
};
